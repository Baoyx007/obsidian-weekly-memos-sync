import {
	App,
	Notice,
	Plugin,
	PluginSettingTab,
	Setting,
	TFile,
	moment,
	normalizePath,
	requestUrl
} from "obsidian";

interface WeeklyMemosSettings {
	periodicRoot: string;
	templatePath: string;
	memosHeader: string;
	apiUrl: string;
	token: string;
	tag: string;
	syncIntervalMinutes: number;
	autoSyncOnStartup: boolean;
	openOnStartup: boolean;
	syncAttachments: boolean;
	attachmentFolder: string;
	imageWidth: number;
	enableXPreview: boolean;
	enableWebPreview: boolean;
	enableAudioTranscription: boolean;
	transcriptionApiUrl: string;
	transcriptionApiKey: string;
	transcriptionModel: string;
	transcriptionLanguage: string;
}

interface MemoAttachment {
	name?: string;
	uid?: string;
	id?: string | number;
	filename?: string;
	type?: string;
	externalLink?: string;
}

interface MemoItem {
	name?: string;
	uid?: string;
	id?: string | number;
	content?: string;
	createdTs?: number;
	displayTs?: number;
	updatedTs?: number;
	createTime?: string;
	displayTime?: string;
	updateTime?: string;
	attachments?: MemoAttachment[];
	resources?: MemoAttachment[];
	resourceList?: MemoAttachment[];
}

interface WeekContext {
	isoYear: number;
	isoWeek: number;
	weekStr: string;
	monday: moment.Moment;
	nextMonday: moment.Moment;
	dir: string;
	filePath: string;
}

const DEFAULT_SETTINGS: WeeklyMemosSettings = {
	periodicRoot: "PeriodicNotes",
	templatePath: "",
	memosHeader: "## Memos",
	apiUrl: "",
	token: "",
	tag: "#memo",
	syncIntervalMinutes: 60,
	autoSyncOnStartup: true,
	openOnStartup: false,
	syncAttachments: true,
	attachmentFolder: "",
	imageWidth: 300,
	enableXPreview: true,
	enableWebPreview: true,
	enableAudioTranscription: false,
	transcriptionApiUrl: "https://api.groq.com/openai/v1/audio/transcriptions",
	transcriptionApiKey: "",
	transcriptionModel: "whisper-large-v3-turbo",
	transcriptionLanguage: ""
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"]);
const AUDIO_EXTS = new Set(["mp3", "wav", "m4a", "ogg", "oga", "opus", "flac", "aac", "amr", "webm"]);
const VIDEO_EXTS = new Set(["mp4", "mov", "mkv"]);
const EMBED_EXTS = new Set([...IMAGE_EXTS, ...AUDIO_EXTS, ...VIDEO_EXTS, "pdf"]);

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return Promise.race([
		promise,
		new Promise<T>((_, reject) => window.setTimeout(() => reject(new Error("timeout")), ms))
	]);
}

function decodeHtmlEntities(str: string): string {
	if (!str) return "";
	return str
		.replace(/&amp;/g, "&")
		.replace(/&lt;/g, "<")
		.replace(/&gt;/g, ">")
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&nbsp;/g, " ")
		.replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(parseInt(n, 10)))
		.replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function sanitizeFilename(name: string): string {
	return (
		String(name || "attachment")
			.replace(/[\\/:*?"<>|#^\[\]]+/g, "_")
			.replace(/\s+/g, " ")
			.trim() || "attachment"
	);
}

function truncateText(text: string, maxLen: number): string {
	const clean = String(text || "").replace(/\s+/g, " ").trim();
	if (clean.length <= maxLen) return clean;
	return clean.slice(0, maxLen).trimEnd() + "…";
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getFileExt(filename: string): string {
	const parts = String(filename || "").split(".");
	return parts.length > 1 ? (parts.pop() || "").toLowerCase() : "";
}

function isImageFile(mimeType: string, filename: string): boolean {
	const mime = String(mimeType || "").toLowerCase();
	if (mime.startsWith("image/")) return true;
	return IMAGE_EXTS.has(getFileExt(filename));
}

function isAudioFile(mimeType: string, filename: string): boolean {
	const mime = String(mimeType || "").toLowerCase();
	if (mime.startsWith("audio/")) return true;
	return AUDIO_EXTS.has(getFileExt(filename));
}

function isEmbeddable(mimeType: string, filename: string): boolean {
	const mime = String(mimeType || "").toLowerCase();
	if (
		mime.startsWith("image/") ||
		mime.startsWith("audio/") ||
		mime.startsWith("video/") ||
		mime === "application/pdf"
	) {
		return true;
	}
	return EMBED_EXTS.has(getFileExt(filename));
}

function isPrivateOrLocalUrl(urlStr: string): boolean {
	try {
		const u = new URL(urlStr);
		const h = u.hostname.toLowerCase();
		if (h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".local")) return true;
		if (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return true;
		return false;
	} catch {
		return true;
	}
}

function buildMultipartBody(
	fields: Record<string, string>,
	fileField: { fieldName: string; filename: string; contentType: string; data: ArrayBuffer }
): { contentType: string; body: ArrayBuffer } {
	const boundary = "----ObsidianWeeklyMemosBoundary" + Math.random().toString(36).slice(2);
	const enc = new TextEncoder();
	const chunks: Uint8Array[] = [];

	for (const [key, val] of Object.entries(fields)) {
		if (!val) continue;
		chunks.push(
			enc.encode(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`)
		);
	}

	chunks.push(
		enc.encode(
			`--${boundary}\r\nContent-Disposition: form-data; name="${fileField.fieldName}"; filename="${fileField.filename}"\r\nContent-Type: ${fileField.contentType}\r\n\r\n`
		)
	);
	chunks.push(new Uint8Array(fileField.data));
	chunks.push(enc.encode(`\r\n--${boundary}--\r\n`));

	const totalLen = chunks.reduce((sum, c) => sum + c.byteLength, 0);
	const body = new Uint8Array(totalLen);
	let offset = 0;
	for (const c of chunks) {
		body.set(c, offset);
		offset += c.byteLength;
	}

	return {
		contentType: `multipart/form-data; boundary=${boundary}`,
		body: body.buffer
	};
}

export default class WeeklyMemosSyncPlugin extends Plugin {
	settings: WeeklyMemosSettings = DEFAULT_SETTINGS;
	private intervalId: number | null = null;

	async onload(): Promise<void> {
		await this.loadSettings();

		this.addRibbonIcon("calendar-clock", "Sync this week's Memos", async () => {
			await this.runSync({ manual: true, openAfter: true, weekOffset: 0 });
		});

		this.addCommand({
			id: "sync-weekly-memos-now",
			name: "Sync this week's Memos",
			callback: async () => {
				await this.runSync({ manual: true, openAfter: false, weekOffset: 0 });
			}
		});

		this.addCommand({
			id: "sync-last-week-memos",
			name: "Sync last week's Memos",
			callback: async () => {
				await this.runSync({ manual: true, openAfter: false, weekOffset: -1 });
			}
		});

		this.addCommand({
			id: "open-current-weekly-note",
			name: "Open current weekly note",
			callback: async () => {
				const file = await this.ensureWeeklyNote(0);
				if (file) await this.openWeeklyFile(file);
			}
		});

		this.addSettingTab(new WeeklyMemosSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(async () => {
			if (this.settings.openOnStartup) {
				const file = await this.ensureWeeklyNote(0);
				if (file) await this.openWeeklyFile(file);
			}
			if (this.settings.autoSyncOnStartup) {
				void this.runSync({ manual: false, openAfter: false, weekOffset: 0 });
			}
			this.setupInterval();
		});
	}

	onunload(): void {
		this.clearSyncInterval();
	}

	private clearSyncInterval(): void {
		if (this.intervalId !== null) {
			window.clearInterval(this.intervalId);
			this.intervalId = null;
		}
	}

	setupInterval(): void {
		this.clearSyncInterval();
		const mins = Math.max(5, Number(this.settings.syncIntervalMinutes) || 60);
		this.intervalId = this.registerInterval(
			window.setInterval(() => {
				void this.runSync({ manual: false, openAfter: false, weekOffset: 0 });
			}, mins * 60 * 1000)
		);
	}

	async loadSettings(): Promise<void> {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.setupInterval();
	}

	private getMemosOrigin(): string {
		const base = (this.settings.apiUrl || "").trim().replace(/\/+$/, "");
		if (!base) return "";
		return base.replace(/\/api(?:\/v[12])?\/memos?$/i, "");
	}

	private getAuthHeaders(): Record<string, string> {
		const headers: Record<string, string> = {};
		if (this.settings.token) {
			headers["Authorization"] = `Bearer ${this.settings.token.trim()}`;
		}
		return headers;
	}

	private getWeekContext(weekOffset = 0): WeekContext {
		const m = moment().add(weekOffset, "weeks");
		const isoYear = m.isoWeekYear();
		const isoWeek = m.isoWeek();
		const weekStr = `${isoYear}-W${String(isoWeek).padStart(2, "0")}`;
		const monday = m.clone().startOf("isoWeek");
		const nextMonday = monday.clone().add(7, "days");
		const dir = normalizePath(`${this.settings.periodicRoot}/${isoYear}/Weekly`);
		const filePath = normalizePath(`${dir}/${weekStr}.md`);
		return { isoYear, isoWeek, weekStr, monday, nextMonday, dir, filePath };
	}

	private async renderTemplate(isoWeek: number): Promise<string> {
		const tplPath = (this.settings.templatePath || "").trim();
		if (tplPath) {
			const tplFile = this.app.vault.getAbstractFileByPath(normalizePath(tplPath));
			if (tplFile instanceof TFile) {
				let content = await this.app.vault.cachedRead(tplFile);
				content = content.replace(
					/<%\*\s*let weekNum[\s\S]*?\{ -%>\n?([\s\S]*?)<%\*\s*\}\s*-%>\n?/g,
					(_, inner: string) => (isoWeek % 2 !== 0 ? inner : "")
				);
				content = content.replace(/<%[\s\S]*?%>/g, "");
				return content;
			}
		}
		return `# Review\n\n${this.settings.memosHeader || "## Memos"}\n\n# Tasks\n`;
	}

	private async ensureFolder(dirPath: string): Promise<void> {
		if (!dirPath || dirPath === "/" || dirPath === ".") return;
		const parts = normalizePath(dirPath).split("/").filter(Boolean);
		let cur = "";
		for (const part of parts) {
			cur = cur ? `${cur}/${part}` : part;
			if (!this.app.vault.getAbstractFileByPath(cur)) {
				try {
					await this.app.vault.createFolder(cur);
				} catch {
					// Folder may already exist
				}
			}
		}
	}

	async ensureWeeklyNote(weekOffset = 0): Promise<TFile> {
		const ctx = this.getWeekContext(weekOffset);
		const existing = this.app.vault.getAbstractFileByPath(ctx.filePath);
		if (existing instanceof TFile) {
			return existing;
		}
		await this.ensureFolder(ctx.dir);
		const content = await this.renderTemplate(ctx.isoWeek);
		return await this.app.vault.create(ctx.filePath, content);
	}

	async openWeeklyFile(file: TFile): Promise<void> {
		let existingLeaf: ReturnType<typeof this.app.workspace.getLeaf> | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const viewState = leaf.getViewState();
			if (viewState.state?.file === file.path) {
				existingLeaf = leaf;
			}
		});
		if (existingLeaf) {
			this.app.workspace.setActiveLeaf(existingLeaf, { focus: true });
			return;
		}
		const leaf = this.app.workspace.getLeaf("tab");
		await leaf.openFile(file, { active: true });
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
	}

	private parseTimestamp(item: MemoItem): moment.Moment | null {
		for (const k of ["createdTs", "displayTs", "updatedTs"] as const) {
			const val = item[k];
			if (typeof val === "number" && val > 0) {
				return moment.unix(val);
			}
		}
		for (const k of ["createTime", "displayTime", "updateTime"] as const) {
			const val = item[k];
			if (typeof val === "string" && val) {
				const parsed = moment(val);
				if (parsed.isValid()) return parsed;
			}
		}
		return null;
	}

	private parseMemoId(item: MemoItem): string {
		if (item.uid) return String(item.uid).trim();
		if (item.id !== undefined && item.id !== null) return String(item.id).trim();
		if (typeof item.name === "string" && item.name.includes("/")) {
			return (item.name.split("/").pop() || "").trim();
		}
		return "";
	}

	private resolveAttachmentDir(noteDir: string): string {
		const custom = (this.settings.attachmentFolder || "").trim();
		const vaultWithConfig = this.app.vault as unknown as {
			getConfig?: (key: string) => unknown;
		};
		const vaultSetting =
			typeof vaultWithConfig.getConfig === "function"
				? String(vaultWithConfig.getConfig("attachmentFolderPath") || "")
				: "";
		const raw = custom || vaultSetting || "./attachments";
		if (raw === "/" || raw === "") return "";
		if (raw === "./") return normalizePath(noteDir);
		if (raw.startsWith("./")) {
			return normalizePath(`${noteDir}/${raw.slice(2)}`);
		}
		return normalizePath(raw);
	}

	private getMemoAttachments(item: MemoItem): MemoAttachment[] {
		const list = item.attachments || item.resources || item.resourceList || [];
		return Array.isArray(list) ? list : [];
	}

	private formatAttachmentEmbed(mimeType: string, finalName: string): string {
		if (isImageFile(mimeType, finalName)) {
			const w = parseInt(String(this.settings.imageWidth), 10);
			return !isNaN(w) && w > 0 ? `![[${finalName}|${w}]]` : `![[${finalName}]]`;
		}
		if (isEmbeddable(mimeType, finalName)) {
			return `![[${finalName}]]`;
		}
		return `[[${finalName}]]`;
	}

	private async transcribeAudio(
		arrayBuffer: ArrayBuffer,
		filename: string,
		mimeType: string
	): Promise<string> {
		if (!this.settings.enableAudioTranscription) return "";
		const apiUrl = (this.settings.transcriptionApiUrl || "").trim();
		if (!apiUrl) return "";

		const uploadFilename = String(filename || "audio.ogg").replace(/\.oga$/i, ".ogg");
		const uploadMime = mimeType && mimeType.startsWith("audio/") ? mimeType : "audio/ogg";

		const fields: Record<string, string> = {
			model: (this.settings.transcriptionModel || "whisper-large-v3-turbo").trim(),
			response_format: "json"
		};
		const lang = (this.settings.transcriptionLanguage || "").trim();
		if (lang) fields.language = lang;

		const { contentType, body } = buildMultipartBody(fields, {
			fieldName: "file",
			filename: uploadFilename,
			contentType: uploadMime,
			data: arrayBuffer
		});

		const headers: Record<string, string> = { "Content-Type": contentType };
		const apiKey = (this.settings.transcriptionApiKey || "").trim();
		if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;

		try {
			const resp = await withTimeout(
				requestUrl({
					url: apiUrl,
					method: "POST",
					headers,
					body,
					throw: false
				}),
				20000
			);
			if (resp.status >= 200 && resp.status < 300) {
				const parsed = resp.json as { text?: string } | null;
				return (parsed?.text || resp.text || "").trim();
			}
		} catch {
			// Silent fallback on timeout/network failure
		}
		return "";
	}

	private async syncMemoAttachments(
		item: MemoItem,
		noteDir: string
	): Promise<{ embeds: string[]; transcripts: string[] }> {
		if (!this.settings.syncAttachments) return { embeds: [], transcripts: [] };
		const attachments = this.getMemoAttachments(item);
		if (attachments.length === 0) return { embeds: [], transcripts: [] };

		const origin = this.getMemosOrigin();
		const headers = this.getAuthHeaders();
		const targetDir = this.resolveAttachmentDir(noteDir);
		await this.ensureFolder(targetDir);

		const embeds: string[] = [];
		const transcripts: string[] = [];

		for (const att of attachments) {
			const attName = String(att.name || "").trim();
			const rawId =
				att.uid ||
				att.id ||
				(attName.includes("/") ? attName.split("/").pop() : "") ||
				String(Date.now());
			const shortId = String(rawId).slice(0, 8);
			const rawFilename =
				att.filename || (attName ? attName.split("/").pop() : "") || `attachment-${shortId}`;
			const mimeType = att.type || "";
			const safeFilename = sanitizeFilename(rawFilename);
			const finalName = `${shortId}-${safeFilename}`;
			const targetPath = targetDir
				? normalizePath(`${targetDir}/${finalName}`)
				: normalizePath(finalName);

			let audioBuffer: ArrayBuffer | null = null;
			let resolvedMime = mimeType;

			const existingFile = this.app.vault.getAbstractFileByPath(targetPath);
			if (existingFile instanceof TFile) {
				embeds.push(this.formatAttachmentEmbed(mimeType, finalName));
				if (this.settings.enableAudioTranscription && isAudioFile(mimeType, finalName)) {
					try {
						audioBuffer = await this.app.vault.readBinary(existingFile);
					} catch {
						// Ignore read errors
					}
				}
			} else if (att.externalLink && /^https?:\/\//i.test(att.externalLink)) {
				if (isImageFile(mimeType, rawFilename)) {
					const w = parseInt(String(this.settings.imageWidth), 10);
					embeds.push(
						!isNaN(w) && w > 0
							? `![${safeFilename}|${w}](${att.externalLink})`
							: `![${safeFilename}](${att.externalLink})`
					);
				} else if (isEmbeddable(mimeType, rawFilename)) {
					embeds.push(`![${safeFilename}](${att.externalLink})`);
				} else {
					embeds.push(`[${safeFilename}](${att.externalLink})`);
				}
				continue;
			} else if (origin) {
				const encodedFn = encodeURIComponent(rawFilename);
				const candidateUrls: string[] = [];
				if (attName) {
					candidateUrls.push(`${origin}/file/${attName}/${encodedFn}`);
					candidateUrls.push(`${origin}/file/${attName}`);
				}
				if (rawId) {
					candidateUrls.push(`${origin}/file/attachments/${rawId}/${encodedFn}`);
					candidateUrls.push(`${origin}/file/resources/${rawId}/${encodedFn}`);
					candidateUrls.push(`${origin}/o/r/${rawId}/${encodedFn}`);
					candidateUrls.push(`${origin}/o/r/${rawId}`);
				}

				let downloaded = false;
				for (const url of candidateUrls) {
					try {
						const resp = await withTimeout(
							requestUrl({ url, method: "GET", headers, throw: false }),
							8000
						);
						if (
							resp.status >= 200 &&
							resp.status < 300 &&
							resp.arrayBuffer &&
							resp.arrayBuffer.byteLength > 0
						) {
							const ct = String(
								resp.headers?.["content-type"] || resp.headers?.["Content-Type"] || ""
							).toLowerCase();
							if (ct.includes("text/html") && !mimeType.includes("html")) {
								continue;
							}
							resolvedMime = mimeType || ct;
							await this.app.vault.createBinary(targetPath, resp.arrayBuffer);
							embeds.push(this.formatAttachmentEmbed(resolvedMime, finalName));
							if (this.settings.enableAudioTranscription && isAudioFile(resolvedMime, finalName)) {
								audioBuffer = resp.arrayBuffer;
							}
							downloaded = true;
							break;
						}
					} catch {
						continue;
					}
				}

				if (!downloaded && candidateUrls.length > 0) {
					embeds.push(`[${safeFilename}](${candidateUrls[0]})`);
				}
			}

			if (audioBuffer) {
				const text = await this.transcribeAudio(audioBuffer, finalName, resolvedMime);
				if (text) transcripts.push(text);
			}
		}

		return { embeds, transcripts };
	}

	private async fetchXPreview(user: string, tweetId: string): Promise<string[] | null> {
		try {
			const resp = await withTimeout(
				requestUrl({
					url: `https://api.fxtwitter.com/${encodeURIComponent(user || "i")}/status/${tweetId}`,
					method: "GET",
					headers: { "User-Agent": "Mozilla/5.0 (compatible; WeeklyMemosSync/1.0)" },
					throw: false
				}),
				5000
			);
			const data = resp.json as {
				tweet?: {
					text?: string;
					author?: { name?: string; screen_name?: string };
					media?: { photos?: unknown[]; videos?: unknown[] };
					quote?: { text?: string; author?: { name?: string; screen_name?: string } };
				};
			} | null;

			if (resp.status >= 200 && resp.status < 300 && data?.tweet) {
				const tw = data.tweet;
				const authorName = tw.author?.name || user || "X";
				const handle = tw.author?.screen_name ? `@${tw.author.screen_name}` : "";
				const text = truncateText(tw.text || "", 260);
				const mediaTags: string[] = [];
				const photos = tw.media?.photos || [];
				const videos = tw.media?.videos || [];
				if (photos.length > 0) mediaTags.push(`${photos.length} photo${photos.length > 1 ? "s" : ""}`);
				if (videos.length > 0) mediaTags.push(`${videos.length} video${videos.length > 1 ? "s" : ""}`);
				const mediaSuffix = mediaTags.length > 0 ? ` [${mediaTags.join(" / ")}]` : "";
				const lines: string[] = [];
				lines.push(`> **${authorName}**${handle ? ` (${handle})` : ""} · X${mediaSuffix}`);
				if (text) lines.push(`> ${text}`);
				if (tw.quote?.text) {
					const qAuthor = tw.quote.author?.screen_name
						? `@${tw.quote.author.screen_name}`
						: tw.quote.author?.name || "Quote";
					lines.push(`> ↳ ${qAuthor}: ${truncateText(tw.quote.text, 140)}`);
				}
				return lines;
			}
		} catch {
			// Fall through to oEmbed
		}

		try {
			const oembedUrl = `https://publish.twitter.com/oembed?url=${encodeURIComponent(
				`https://twitter.com/${user || "i"}/status/${tweetId}`
			)}&omit_script=true`;
			const resp = await withTimeout(
				requestUrl({ url: oembedUrl, method: "GET", throw: false }),
				4500
			);
			const data = resp.json as { author_name?: string; html?: string } | null;
			if (resp.status >= 200 && resp.status < 300 && data?.html) {
				const authorName = data.author_name || user || "X";
				const plain = decodeHtmlEntities(
					String(data.html)
						.replace(/<br\s*\/?>/gi, " ")
						.replace(/<[^>]+>/g, " ")
				);
				const text = truncateText(plain, 240);
				if (text) {
					return [`> **${authorName}** · X`, `> ${text}`];
				}
			}
		} catch {
			// Ignore
		}

		return null;
	}

	private async fetchWebPreview(
		urlStr: string
	): Promise<{ title: string; description: string } | null> {
		if (isPrivateOrLocalUrl(urlStr)) return null;
		if (/\.(png|jpe?g|gif|webp|svg|pdf|mp4|mov|zip|tar|gz)(\?.*)?$/i.test(urlStr)) return null;
		try {
			const resp = await withTimeout(
				requestUrl({
					url: urlStr,
					method: "GET",
					headers: { "User-Agent": "Mozilla/5.0 (compatible; WeeklyMemosSync/1.0)" },
					throw: false
				}),
				4500
			);
			if (resp.status < 200 || resp.status >= 300) return null;
			const ct = String(
				resp.headers?.["content-type"] || resp.headers?.["Content-Type"] || ""
			).toLowerCase();
			if (ct && !ct.includes("text/html") && !ct.includes("application/xhtml")) return null;
			const html = (resp.text || "").slice(0, 65536);
			if (!html) return null;

			const getMeta = (attr: string, val: string): string => {
				const re1 = new RegExp(
					`<meta[^>]+${attr}=["']${escapeRegExp(val)}["'][^>]+content=["']([^"']+)["']`,
					"i"
				);
				const re2 = new RegExp(
					`<meta[^>]+content=["']([^"']+)["'][^>]+${attr}=["']${escapeRegExp(val)}["']`,
					"i"
				);
				const m = re1.exec(html) || re2.exec(html);
				return m ? decodeHtmlEntities(m[1]).replace(/\s+/g, " ").trim() : "";
			};

			let title = getMeta("property", "og:title") || getMeta("name", "twitter:title");
			if (!title) {
				const tm = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
				if (tm) title = decodeHtmlEntities(tm[1]).replace(/\s+/g, " ").trim();
			}
			const desc = getMeta("property", "og:description") || getMeta("name", "description");

			if (!title && !desc) return null;
			return {
				title: title ? truncateText(title, 100) : "",
				description: desc ? truncateText(desc, 160) : ""
			};
		} catch {
			return null;
		}
	}

	private async enrichMemoBody(
		body: string
	): Promise<{ body: string; previewBlocks: string[] }> {
		let enrichedBody = body;
		const previewBlocks: string[] = [];
		const seenUrls = new Set<string>();

		const urlRe = /https?:\/\/[^\s<>"')\]`]+/gi;
		const matches = body.match(urlRe) || [];

		for (const rawUrl of matches) {
			const url = rawUrl.replace(/[.,;:!?]+$/, "");
			if (seenUrls.has(url)) continue;
			seenUrls.add(url);
			if (seenUrls.size > 3) break;

			const xMatch =
				/^https?:\/\/(?:(?:www\.|mobile\.)?(?:x\.com|twitter\.com))\/([A-Za-z0-9_]+)\/status\/(\d+)/i.exec(
					url
				);
			if (xMatch) {
				if (!this.settings.enableXPreview) continue;
				const lines = await this.fetchXPreview(xMatch[1], xMatch[2]);
				if (lines && lines.length > 0) {
					previewBlocks.push(...lines);
				}
				continue;
			}

			if (this.settings.enableWebPreview) {
				const meta = await this.fetchWebPreview(url);
				if (meta) {
					if (meta.title) {
						const safeTitle = meta.title.replace(/[\[\]]/g, "");
						const mdSelfRe = new RegExp(
							`\\[${escapeRegExp(url)}\\]\\(${escapeRegExp(url)}\\)`,
							"g"
						);
						if (mdSelfRe.test(enrichedBody)) {
							enrichedBody = enrichedBody.replace(mdSelfRe, `[${safeTitle}](${url})`);
						} else if (!enrichedBody.includes(`](${url})`)) {
							enrichedBody = enrichedBody.replace(url, `[${safeTitle}](${url})`);
						}
					}
					if (meta.description && meta.description !== meta.title) {
						previewBlocks.push(`> ${meta.description}`);
					}
				}
			}
		}

		return { body: enrichedBody, previewBlocks };
	}

	private async fetchMemos(): Promise<{ ok: true; items: MemoItem[] } | { ok: false; reason: string }> {
		const origin = this.getMemosOrigin();
		if (!origin) return { ok: false, reason: "no_api" };
		const headers = this.getAuthHeaders();

		const urls = [
			`${origin}/api/memos?pageSize=100`,
			`${origin}/api/v1/memos?pageSize=100`,
			`${origin}/api/v1/memo?limit=100`
		];

		for (const url of urls) {
			try {
				const resp = await withTimeout(
					requestUrl({ url, method: "GET", headers, throw: false }),
					4000
				);
				if (resp.status >= 200 && resp.status < 300) {
					const data = resp.json as
						| MemoItem[]
						| { memos?: MemoItem[]; data?: MemoItem[] }
						| null;
					if (Array.isArray(data)) return { ok: true, items: data };
					if (data && Array.isArray(data.memos)) return { ok: true, items: data.memos };
					if (data && Array.isArray(data.data)) return { ok: true, items: data.data };
				}
			} catch {
				continue;
			}
		}
		return { ok: false, reason: "unreachable" };
	}

	async runSync(options: { manual?: boolean; openAfter?: boolean; weekOffset?: number } = {}): Promise<void> {
		const manual = Boolean(options.manual);
		const openAfter = Boolean(options.openAfter);
		const weekOffset = options.weekOffset ?? 0;

		const ctx = this.getWeekContext(weekOffset);
		const existedBefore = Boolean(this.app.vault.getAbstractFileByPath(ctx.filePath));
		const file = await this.ensureWeeklyNote(weekOffset);

		if (openAfter && file) {
			await this.openWeeklyFile(file);
		}

		let syncedCount = 0;
		let attachmentCount = 0;
		let statusMsg = "";
		const fetched = await this.fetchMemos();

		if (fetched.ok) {
			const noteTxt = await this.app.vault.read(file);
			const dated: Array<{ ts: moment.Moment; mid: string; body: string; item: MemoItem }> = [];
			for (const item of fetched.items) {
				const ts = this.parseTimestamp(item);
				const mid = this.parseMemoId(item);
				const body = (item.content || "").trim();
				const atts = this.getMemoAttachments(item);
				if (!ts || !mid || (!body && atts.length === 0)) continue;
				if (ts.isSameOrAfter(ctx.monday) && ts.isBefore(ctx.nextMonday)) {
					dated.push({ ts, mid, body, item });
				}
			}
			dated.sort((a, b) => a.ts.valueOf() - b.ts.valueOf());

			const tag = (this.settings.tag || "").trim();
			const newLines: string[] = [];

			for (const { ts, mid, body, item } of dated) {
				const marker = `^memos-${mid}`;
				if (noteTxt.includes(marker)) continue;

				const { body: enrichedBody, previewBlocks } = body
					? await this.enrichMemoBody(body)
					: { body: "", previewBlocks: [] };
				const { embeds: attEmbeds, transcripts } = await this.syncMemoAttachments(item, ctx.dir);
				attachmentCount += attEmbeds.length;

				const tsLabel = ts.format("MM-DD HH:mm");
				const suffix =
					!tag || enrichedBody.includes(tag) ? ` ${marker}` : ` ${tag} ${marker}`;
				const lines = enrichedBody ? enrichedBody.split(/\r?\n/) : [];

				let first = "";
				const subLines: string[] = [];

				if (lines.length > 0) {
					first = lines[0];
					for (const l of lines.slice(1)) subLines.push(`  ${l}`);
					for (const tr of transcripts) subLines.push(`  > 🎙️ ${tr}`);
					for (const p of previewBlocks) subLines.push(`  ${p}`);
					for (const a of attEmbeds) subLines.push(`  ${a}`);
				} else if (transcripts.length > 0) {
					first = `🎙️ ${transcripts[0]}`;
					for (const tr of transcripts.slice(1)) subLines.push(`  > 🎙️ ${tr}`);
					for (const a of attEmbeds) subLines.push(`  ${a}`);
				} else {
					const hasAudio = attEmbeds.some((e) =>
						/\.(mp3|wav|m4a|ogg|oga|opus|flac|aac)/i.test(e)
					);
					const hasImage = attEmbeds.some((e) =>
						/\.(png|jpe?g|gif|webp|bmp|svg|avif)/i.test(e)
					);
					first = hasAudio ? "🎙️ Audio" : hasImage ? "🖼️ Image" : "📎 Attachment";
					for (const a of attEmbeds) subLines.push(`  ${a}`);
				}

				if (subLines.length > 0) {
					newLines.push(`- ${tsLabel} ${first}${suffix}\n${subLines.join("\n")}`);
				} else {
					newLines.push(`- ${tsLabel} ${first}${suffix}`);
				}
			}

			if (newLines.length > 0) {
				const block = newLines.join("\n") + "\n";
				const header = this.settings.memosHeader || "## Memos";
				const escaped = escapeRegExp(header);
				const secRe = new RegExp(`(^${escaped}\\s*\\n(?:%%[^%]*%%\\s*\\n)?)`, "m");

				await this.app.vault.process(file, (current) => {
					const mSec = secRe.exec(current);
					if (mSec) {
						const start = mSec.index + mSec[0].length;
						const nextH = /^#{1,2}\s+/m.exec(current.slice(start));
						const insertPos = nextH ? start + nextH.index : current.length;
						const prefix = current.slice(0, insertPos).trimEnd() + "\n";
						const suffix =
							insertPos < current.length ? "\n" + current.slice(insertPos).trimStart() : "";
						return prefix + block + suffix;
					}
					return current.trimEnd() + `\n\n${header}\n\n${block}`;
				});
				syncedCount = newLines.length;
			}
			const attPart = attachmentCount > 0 ? ` (${attachmentCount} attachments)` : "";
			statusMsg = `${ctx.weekStr}: synced ${syncedCount} new memos${attPart}`;
		} else if (fetched.reason === "no_api") {
			statusMsg = `${ctx.weekStr} ready (Memos API not configured)`;
		} else {
			statusMsg = `${ctx.weekStr} ready (Memos server unreachable)`;
		}

		if (manual || !existedBefore || syncedCount > 0) {
			new Notice(`Weekly Memos Sync: ${statusMsg}`);
		}
	}
}

class WeeklyMemosSettingTab extends PluginSettingTab {
	plugin: WeeklyMemosSyncPlugin;

	constructor(app: App, plugin: WeeklyMemosSyncPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl).setName("Weekly note").setHeading();

		new Setting(containerEl)
			.setName("Periodic notes folder")
			.setDesc("Weekly notes are created at <folder>/YYYY/Weekly/YYYY-Www.md.")
			.addText((t) =>
				t
					.setPlaceholder("PeriodicNotes")
					.setValue(this.plugin.settings.periodicRoot)
					.onChange(async (v) => {
						this.plugin.settings.periodicRoot = v.trim() || "PeriodicNotes";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Weekly template path")
			.setDesc("Optional template file path in your vault.")
			.addText((t) =>
				t
					.setPlaceholder("Templates/Weekly.md")
					.setValue(this.plugin.settings.templatePath)
					.onChange(async (v) => {
						this.plugin.settings.templatePath = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Memos section heading")
			.setDesc("Heading under which synced memos will be inserted.")
			.addText((t) =>
				t
					.setPlaceholder("## Memos")
					.setValue(this.plugin.settings.memosHeader)
					.onChange(async (v) => {
						this.plugin.settings.memosHeader = v.trim() || "## Memos";
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Tag to append")
			.setDesc("Optional tag added to synced memo items (leave blank to disable).")
			.addText((t) =>
				t
					.setPlaceholder("#memo")
					.setValue(this.plugin.settings.tag)
					.onChange(async (v) => {
						this.plugin.settings.tag = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl).setName("Memos server").setHeading();

		new Setting(containerEl)
			.setName("Memos API URL")
			.setDesc("Supports Memos v0.24+ (/api/memos) and legacy /api/v1/memos.")
			.addText((t) =>
				t
					.setPlaceholder("https://memos.example.com/api/memos")
					.setValue(this.plugin.settings.apiUrl)
					.onChange(async (v) => {
						this.plugin.settings.apiUrl = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Access token")
			.setDesc("Personal access token generated in Memos settings.")
			.addText((t) => {
				t.inputEl.type = "password";
				t.setValue(this.plugin.settings.token).onChange(async (v) => {
					this.plugin.settings.token = v.trim();
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl).setName("Attachments and link previews").setHeading();

		new Setting(containerEl)
			.setName("Download attachments")
			.setDesc("Download Memos images, audio, and files locally and embed them.")
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.syncAttachments).onChange(async (v) => {
					this.plugin.settings.syncAttachments = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Image display width (px)")
			.setDesc("Limits embedded image width (e.g. 300 renders ![[image|300]]; 0 uses full size).")
			.addText((t) =>
				t.setValue(String(this.plugin.settings.imageWidth)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 0) {
						this.plugin.settings.imageWidth = n;
						await this.plugin.saveSettings();
					}
				})
			);

		new Setting(containerEl)
			.setName("Attachment folder override")
			.setDesc("Leave blank to follow your vault's attachment folder setting.")
			.addText((t) =>
				t
					.setPlaceholder("Leave blank to follow vault setting")
					.setValue(this.plugin.settings.attachmentFolder)
					.onChange(async (v) => {
						this.plugin.settings.attachmentFolder = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("X / Twitter link previews")
			.setDesc("Fetch tweet author, text excerpt, and quoted tweet via FxTwitter / Twitter oEmbed.")
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.enableXPreview).onChange(async (v) => {
					this.plugin.settings.enableXPreview = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Webpage title and description")
			.setDesc("Expand bare URLs into titled Markdown links with a short summary.")
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.enableWebPreview).onChange(async (v) => {
					this.plugin.settings.enableWebPreview = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl).setName("Audio transcription").setHeading();

		new Setting(containerEl)
			.setName("Enable audio transcription")
			.setDesc("Automatically transcribe .oga, .ogg, .m4a, .mp3, and .wav attachments.")
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.enableAudioTranscription).onChange(async (v) => {
					this.plugin.settings.enableAudioTranscription = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Transcription API URL")
			.setDesc("Any OpenAI-compatible /audio/transcriptions endpoint (Groq, OpenAI, SiliconFlow, or self-hosted Whisper).")
			.addText((t) =>
				t
					.setPlaceholder("https://api.groq.com/openai/v1/audio/transcriptions")
					.setValue(this.plugin.settings.transcriptionApiUrl)
					.onChange(async (v) => {
						this.plugin.settings.transcriptionApiUrl = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Transcription API key")
			.setDesc("Leave blank for local self-hosted Whisper servers without authentication.")
			.addText((t) => {
				t.inputEl.type = "password";
				t.setValue(this.plugin.settings.transcriptionApiKey).onChange(async (v) => {
					this.plugin.settings.transcriptionApiKey = v.trim();
					await this.plugin.saveSettings();
				});
			});

		new Setting(containerEl)
			.setName("Transcription model")
			.setDesc("For example: whisper-large-v3-turbo (Groq), whisper-1 (OpenAI), or FunAudioLLM/SenseVoiceSmall.")
			.addText((t) =>
				t.setValue(this.plugin.settings.transcriptionModel).onChange(async (v) => {
					this.plugin.settings.transcriptionModel = v.trim() || "whisper-large-v3-turbo";
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Transcription language")
			.setDesc("Optional ISO-639-1 language code (e.g. en, zh). Leave blank for auto-detection.")
			.addText((t) =>
				t
					.setPlaceholder("Auto")
					.setValue(this.plugin.settings.transcriptionLanguage)
					.onChange(async (v) => {
						this.plugin.settings.transcriptionLanguage = v.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl).setName("Automation").setHeading();

		new Setting(containerEl)
			.setName("Auto-sync interval (minutes)")
			.setDesc("Minimum 5 minutes.")
			.addText((t) =>
				t.setValue(String(this.plugin.settings.syncIntervalMinutes)).onChange(async (v) => {
					const n = parseInt(v, 10);
					if (!isNaN(n) && n >= 5) {
						this.plugin.settings.syncIntervalMinutes = n;
						await this.plugin.saveSettings();
					}
				})
			);

		new Setting(containerEl)
			.setName("Auto-sync on startup")
			.setDesc("Run a non-blocking background sync when the vault opens.")
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.autoSyncOnStartup).onChange(async (v) => {
					this.plugin.settings.autoSyncOnStartup = v;
					await this.plugin.saveSettings();
				})
			);

		new Setting(containerEl)
			.setName("Open weekly note on startup")
			.setDesc("Immediately open this week's note when the vault opens.")
			.addToggle((tg) =>
				tg.setValue(this.plugin.settings.openOnStartup).onChange(async (v) => {
					this.plugin.settings.openOnStartup = v;
					await this.plugin.saveSettings();
				})
			);
	}
}
