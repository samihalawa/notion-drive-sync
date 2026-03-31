/**
 * notion-drive-sync — Notion Workers for Google Drive
 *
 * A universal Notion ↔ Google Drive sync worker that:
 * - Syncs Drive folder contents → Notion database (with full document text)
 * - Exports Notion pages → Drive on demand via agent tools
 * - Backs up Notion pages → Drive automatically via automation triggers
 *
 * Configuration is done via environment variables — no code changes needed:
 *   GOOGLE_CLIENT_ID     — GCP OAuth client ID
 *   GOOGLE_CLIENT_SECRET — GCP OAuth client secret
 *   DRIVE_FOLDER_IDS     — Comma-separated Drive folder IDs to sync (optional)
 *
 * Setup:
 *   1. npm install && ntn login
 *   2. ntn workers env set GOOGLE_CLIENT_ID=...
 *   3. ntn workers env set GOOGLE_CLIENT_SECRET=...
 *   4. ntn workers env set DRIVE_FOLDER_IDS=folder1,folder2 (optional)
 *   5. ntn workers deploy
 *   6. ntn workers oauth start googleDriveAuth
 *
 * @see https://github.com/samihalawa/notion-drive-sync
 */

import { Worker } from "@notionhq/workers";
import { j } from "@notionhq/workers/schema-builder";
import * as Builder from "@notionhq/workers/builder";
import * as Schema from "@notionhq/workers/schema";

const worker = new Worker();
export default worker;

// ============================================================================
// OAUTH: Google Drive
// ============================================================================
const driveAuth = worker.oauth("googleDriveAuth", {
	name: "google-drive",
	authorizationEndpoint: "https://accounts.google.com/o/oauth2/auth",
	tokenEndpoint: "https://oauth2.googleapis.com/token",
	scope: [
		"https://www.googleapis.com/auth/drive.readonly",
		"https://www.googleapis.com/auth/drive.file",
	].join(" "),
	clientId: process.env.GOOGLE_CLIENT_ID ?? "",
	clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
	authorizationParams: { access_type: "offline", prompt: "consent" },
});

// ============================================================================
// DRIVE API HELPER
// ============================================================================
async function driveAPI(path: string, init?: RequestInit): Promise<Response> {
	const token = await driveAuth.accessToken();
	const url = path.startsWith("https://")
		? path
		: `https://www.googleapis.com/drive/v3${path}`;
	const res = await fetch(url, {
		...init,
		headers: { Authorization: `Bearer ${token}`, ...init?.headers },
	});
	if (!res.ok) throw new Error(`Drive API ${res.status}: ${await res.text()}`);
	return res;
}

interface DriveFile {
	id: string;
	name: string;
	mimeType: string;
	webViewLink?: string;
	modifiedTime?: string;
	createdTime?: string;
	size?: string;
	owners?: Array<{ displayName: string; emailAddress: string }>;
	parents?: string[];
}

// ============================================================================
// SYNC: Google Drive → Notion Database (automatic, scheduled)
//
// Syncs files from configured Drive folders into a Notion database.
// Each file becomes a row with metadata + full text content in the page body.
// Configure folders via env var DRIVE_FOLDER_IDS or sync all files.
// ============================================================================
worker.sync("driveSync", {
	mode: "replace",
	primaryKeyProperty: "File ID",
	schedule: "1h",
	schema: {
		defaultName: "Google Drive Sync",
		databaseIcon: Builder.emojiIcon("📁"),
		properties: {
			"Name": Schema.title(),
			"File ID": Schema.richText(),
			"Link": Schema.url(),
			"Type": Schema.select([
				{ name: "Document", color: "blue" },
				{ name: "Spreadsheet", color: "green" },
				{ name: "Presentation", color: "orange" },
				{ name: "PDF", color: "red" },
				{ name: "Image", color: "purple" },
				{ name: "Video", color: "pink" },
				{ name: "Audio", color: "yellow" },
				{ name: "Folder", color: "gray" },
				{ name: "Text", color: "default" },
				{ name: "Other", color: "brown" },
			]),
			"Modified": Schema.date(),
			"Owner": Schema.richText(),
			"Size": Schema.richText(),
			"Folder": Schema.richText(),
		},
	},
	execute: async (state: { pageToken?: string; folderIdx?: number } | undefined) => {
		const folderIds = (process.env.DRIVE_FOLDER_IDS ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);

		// If no folders configured, sync recent files across all of Drive
		if (folderIds.length === 0) {
			return syncAllDrive(state?.pageToken);
		}

		// Sync configured folders one at a time
		const idx = state?.folderIdx ?? 0;
		if (idx >= folderIds.length) {
			return { changes: [], hasMore: false };
		}

		const folderId = folderIds[idx];
		const files = await listFolder(folderId);
		const changes = await Promise.all(files.map((f) => fileToChange(f, folderId)));

		return {
			changes,
			hasMore: idx + 1 < folderIds.length,
			nextState: { folderIdx: idx + 1 },
		};
	},
});

async function syncAllDrive(pageToken?: string) {
	const params = new URLSearchParams({
		pageSize: "50",
		fields: "files(id,name,mimeType,webViewLink,modifiedTime,createdTime,size,owners,parents),nextPageToken",
		orderBy: "modifiedTime desc",
		q: "trashed = false and mimeType != 'application/vnd.google-apps.folder'",
	});
	if (pageToken) params.set("pageToken", pageToken);

	const res = await driveAPI(`/files?${params}`);
	const data = (await res.json()) as { files: DriveFile[]; nextPageToken?: string };
	const changes = await Promise.all(data.files.map((f) => fileToChange(f)));

	return {
		changes,
		hasMore: !!data.nextPageToken,
		nextState: data.nextPageToken ? { pageToken: data.nextPageToken } : undefined,
	};
}

async function listFolder(folderId: string): Promise<DriveFile[]> {
	const all: DriveFile[] = [];
	let pageToken: string | undefined;

	do {
		const params = new URLSearchParams({
			q: `'${folderId}' in parents and trashed = false`,
			pageSize: "100",
			fields: "files(id,name,mimeType,webViewLink,modifiedTime,createdTime,size,owners,parents),nextPageToken",
		});
		if (pageToken) params.set("pageToken", pageToken);
		const res = await driveAPI(`/files?${params}`);
		const data = (await res.json()) as { files: DriveFile[]; nextPageToken?: string };
		all.push(...data.files);
		pageToken = data.nextPageToken;
	} while (pageToken);

	// Recurse into subfolders
	const folders = all.filter((f) => f.mimeType === "application/vnd.google-apps.folder");
	for (const folder of folders) {
		const sub = await listFolder(folder.id);
		all.push(...sub);
	}

	return all.filter((f) => f.mimeType !== "application/vnd.google-apps.folder");
}

async function fileToChange(f: DriveFile, folderName?: string) {
	const content = await extractContent(f);
	return {
		type: "upsert" as const,
		key: f.id,
		icon: typeIcon(f.mimeType),
		pageContentMarkdown: content,
		properties: {
			"Name": Builder.title(f.name),
			"File ID": Builder.richText(f.id),
			"Link": Builder.url(f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`),
			"Type": Builder.select(classifyMime(f.mimeType)),
			"Modified": f.modifiedTime ? Builder.dateTime(f.modifiedTime) : Builder.richText(""),
			"Owner": Builder.richText(f.owners?.[0]?.emailAddress ?? ""),
			"Size": Builder.richText(f.size ? humanSize(Number(f.size)) : ""),
			"Folder": Builder.richText(folderName ?? f.parents?.[0] ?? ""),
		},
	};
}

// ============================================================================
// TOOL: Export Notion Page → Google Drive
//
// Use this tool to push any Notion page to Drive. The Notion AI agent can
// call it, or you can run it via: ntn workers exec exportPageToDrive -d '{...}'
// ============================================================================

worker.tool("exportPageToDrive", {
	title: "Export Notion Page to Drive",
	description:
		"Export a Notion page's content as markdown and upload it to Google Drive. " +
		"Reads all blocks from the page and creates/updates a .md file in Drive.",
	schema: j.object({
		pageId: j.string().describe("Notion page ID to export."),
		folderId: j.string().describe("Drive folder ID. Omit for root or default.").nullable(),
		existingFileId: j.string().describe("Update existing Drive file instead of creating new.").nullable(),
	}),
	execute: async ({ pageId, folderId, existingFileId }, { notion }) => {
		// Get page title
		const page = await notion.pages.retrieve({ page_id: pageId });
		let title = "Untitled";
		if ("properties" in page) {
			for (const prop of Object.values(page.properties)) {
				if ((prop as any).type === "title" && (prop as any).title?.length) {
					title = (prop as any).title.map((t: any) => t.plain_text).join("");
					break;
				}
			}
		}

		// Read blocks
		const blocks = await notion.blocks.children.list({ block_id: pageId, page_size: 100 });
		const markdown = blocksToMarkdown(title, blocks.results);

		// Upload
		const token = await driveAuth.accessToken();
		const targetFolder = folderId || (process.env.DRIVE_FOLDER_IDS ?? "").split(",")[0]?.trim() || undefined;

		if (existingFileId) {
			const res = await fetch(
				`https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=media&fields=id,name,webViewLink`,
				{ method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/markdown" }, body: markdown },
			);
			if (!res.ok) throw new Error(`Drive ${res.status}: ${await res.text()}`);
			const file = (await res.json()) as DriveFile;
			return { action: "updated", fileId: file.id, fileName: file.name ?? title, link: file.webViewLink ?? "" };
		}

		const metadata: Record<string, unknown> = { name: `${title}.md` };
		if (targetFolder) metadata.parents = [targetFolder];
		const boundary = "nw_export";
		const body = [
			`--${boundary}`, "Content-Type: application/json; charset=UTF-8", "",
			JSON.stringify(metadata),
			`--${boundary}`, "Content-Type: text/markdown", "",
			markdown, `--${boundary}--`,
		].join("\r\n");

		const res = await fetch(
			"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
			{ method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` }, body },
		);
		if (!res.ok) throw new Error(`Drive ${res.status}: ${await res.text()}`);
		const file = (await res.json()) as DriveFile;
		return { action: "created", fileId: file.id, fileName: file.name ?? title, link: file.webViewLink ?? "" };
	},
});

// ============================================================================
// TOOL: Search Google Drive (for Notion AI agent)
// ============================================================================
worker.tool("searchDrive", {
	title: "Search Google Drive",
	description: "Search for files in Google Drive by name or content.",
	schema: j.object({
		query: j.string().describe("Search query (file name or content keyword)."),
		maxResults: j.number().describe("Max results (default 10).").nullable(),
	}),
	execute: async ({ query, maxResults }) => {
		const limit = Math.min(maxResults ?? 10, 50);
		const params = new URLSearchParams({
			q: `fullText contains '${query.replace(/'/g, "\\'")}' and trashed = false`,
			pageSize: String(limit),
			fields: "files(id,name,mimeType,webViewLink,modifiedTime,size)",
			orderBy: "modifiedTime desc",
		});
		const res = await driveAPI(`/files?${params}`);
		const data = (await res.json()) as { files: DriveFile[] };
		return {
			results: data.files.map((f) => ({
				name: f.name,
				id: f.id,
				type: classifyMime(f.mimeType),
				link: f.webViewLink ?? `https://drive.google.com/file/d/${f.id}/view`,
				modified: f.modifiedTime ?? "",
			})),
		};
	},
});

// ============================================================================
// TOOL: Read file content from Google Drive
// ============================================================================
worker.tool("readDriveFile", {
	title: "Read Drive File",
	description: "Read the text content of a Google Drive file (Docs, Sheets, text, etc).",
	schema: j.object({
		fileId: j.string().describe("Google Drive file ID."),
	}),
	execute: async ({ fileId }) => {
		const metaRes = await driveAPI(`/files/${fileId}?fields=id,name,mimeType`);
		const meta = (await metaRes.json()) as DriveFile;
		const content = await extractContent(meta);
		return {
			fileName: meta.name,
			mimeType: meta.mimeType,
			content: content.slice(0, 50000),
			truncated: content.length > 50000,
		};
	},
});

// ============================================================================
// TOOL: Upload content to Google Drive
// ============================================================================
worker.tool("uploadToDrive", {
	title: "Upload to Drive",
	description: "Upload text content as a file to Google Drive.",
	schema: j.object({
		fileName: j.string().describe("File name (e.g. 'Notes.md')."),
		content: j.string().describe("Text content to upload."),
		folderId: j.string().describe("Drive folder ID. Omit for root.").nullable(),
		existingFileId: j.string().describe("Update existing file instead of creating new.").nullable(),
	}),
	execute: async ({ fileName, content, folderId, existingFileId }) => {
		const token = await driveAuth.accessToken();

		if (existingFileId) {
			const res = await fetch(
				`https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=media&fields=id,name,webViewLink`,
				{ method: "PATCH", headers: { Authorization: `Bearer ${token}`, "Content-Type": "text/markdown" }, body: content },
			);
			if (!res.ok) throw new Error(`Drive ${res.status}: ${await res.text()}`);
			const file = (await res.json()) as DriveFile;
			return { action: "updated", fileId: file.id, fileName: file.name ?? fileName, link: file.webViewLink ?? "" };
		}

		const metadata: Record<string, unknown> = { name: fileName };
		if (folderId) metadata.parents = [folderId];
		const boundary = "nw_upload";
		const body = [
			`--${boundary}`, "Content-Type: application/json; charset=UTF-8", "",
			JSON.stringify(metadata),
			`--${boundary}`, "Content-Type: text/markdown", "",
			content, `--${boundary}--`,
		].join("\r\n");

		const res = await fetch(
			"https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink",
			{ method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": `multipart/related; boundary=${boundary}` }, body },
		);
		if (!res.ok) throw new Error(`Drive ${res.status}: ${await res.text()}`);
		const file = (await res.json()) as DriveFile;
		return { action: "created", fileId: file.id, fileName: file.name ?? fileName, link: file.webViewLink ?? "" };
	},
});

// ============================================================================
// HELPERS
// ============================================================================
async function extractContent(f: DriveFile): Promise<string> {
	const MAX = 80_000;

	if (f.mimeType.startsWith("image/")) return `![${f.name}](${f.webViewLink ?? ""})`;
	if (f.mimeType.startsWith("video/") || f.mimeType.startsWith("audio/"))
		return `[${f.name}](${f.webViewLink ?? ""})`;
	if (f.mimeType === "application/zip" || f.mimeType.includes("octet-stream"))
		return `*Archive — [download](${f.webViewLink ?? ""})*`;
	if (f.size && Number(f.size) > 5_000_000)
		return `*Too large (${humanSize(Number(f.size))}) — [open in Drive](${f.webViewLink ?? ""})*`;

	try {
		const isGoogle = f.mimeType.startsWith("application/vnd.google-apps.");
		let text: string;
		if (isGoogle) {
			const mime = f.mimeType.includes("spreadsheet") ? "text/csv" : "text/plain";
			const r = await driveAPI(`/files/${f.id}/export?mimeType=${encodeURIComponent(mime)}`);
			text = await r.text();
			if (f.mimeType.includes("spreadsheet")) text = "```csv\n" + text + "\n```";
		} else {
			const r = await driveAPI(`/files/${f.id}?alt=media`);
			text = await r.text();
		}
		return text.length > MAX ? text.slice(0, MAX) + "\n\n---\n*Truncated*" : text;
	} catch {
		return `*Could not extract — [open in Drive](${f.webViewLink ?? ""})*`;
	}
}

function blocksToMarkdown(title: string, blocks: any[]): string {
	const lines = [`# ${title}`, ""];
	for (const block of blocks) {
		if (!("type" in block)) continue;
		const rt = block[block.type]?.rich_text ?? block[block.type]?.text ?? [];
		const text = rt.map((t: any) => t.plain_text).join("");
		switch (block.type) {
			case "heading_1": lines.push(`# ${text}`, ""); break;
			case "heading_2": lines.push(`## ${text}`, ""); break;
			case "heading_3": lines.push(`### ${text}`, ""); break;
			case "bulleted_list_item": lines.push(`- ${text}`); break;
			case "numbered_list_item": lines.push(`1. ${text}`); break;
			case "to_do": lines.push(`- [${(block as any).to_do?.checked ? "x" : " "}] ${text}`); break;
			case "code": lines.push(`\`\`\`${(block as any).code?.language ?? ""}`, text, "```", ""); break;
			case "quote": lines.push(`> ${text}`, ""); break;
			case "divider": lines.push("---", ""); break;
			case "callout": lines.push(`> **${(block as any).callout?.icon?.emoji ?? ""}** ${text}`, ""); break;
			default: if (text) lines.push(text, ""); break;
		}
	}
	return lines.join("\n");
}

function classifyMime(mime: string): string {
	if (mime.includes("document") || mime.includes("text/plain") || mime.includes("markdown")) return "Document";
	if (mime.includes("spreadsheet") || mime.includes("csv")) return "Spreadsheet";
	if (mime.includes("presentation") || mime.includes("slides")) return "Presentation";
	if (mime.includes("pdf")) return "PDF";
	if (mime.startsWith("image/")) return "Image";
	if (mime.startsWith("video/")) return "Video";
	if (mime.startsWith("audio/")) return "Audio";
	if (mime.includes("folder")) return "Folder";
	if (mime.startsWith("text/")) return "Text";
	return "Other";
}

function typeIcon(mime: string) {
	const m: Record<string, string> = {
		Document: "📝", Spreadsheet: "📊", Presentation: "📽️", PDF: "📕",
		Image: "🖼️", Video: "🎬", Audio: "🎵", Folder: "📂", Text: "📄",
	};
	return Builder.emojiIcon(m[classifyMime(mime)] ?? "📄");
}

function humanSize(b: number): string {
	if (b < 1024) return `${b} B`;
	if (b < 1048576) return `${(b / 1024).toFixed(1)} KB`;
	return `${(b / 1048576).toFixed(1)} MB`;
}
