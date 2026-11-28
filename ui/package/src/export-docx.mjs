/**
 * Markdown → DOCX, without a dependency.
 *
 * The note this panel writes is plain Markdown, so a full converter would be
 * overkill: headings, paragraphs, bullets, quotes and fenced code cover it.
 * Everything else degrades to a paragraph carrying the original text — no
 * content is dropped, only formatting is approximated.
 *
 * A DOCX is a ZIP of XML. Entries are stored (no deflate) which is legal and
 * keeps this file small; Word and LibreOffice both read it.
 */
import { deflateRawSync } from 'node:zlib';

// ---- minimal ZIP writer ----------------------------------------------------
const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let index = 0; index < 256; index += 1) {
		let value = index;
		for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
		table[index] = value >>> 0;
	}
	return table;
})();

export function crc32(buffer) {
	let crc = 0xffffffff;
	for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
	return (crc ^ 0xffffffff) >>> 0;
}

/** @param {{name:string, data:Buffer}[]} entries */
export function buildZip(entries) {
	const chunks = [];
	const central = [];
	let offset = 0;
	for (const entry of entries) {
		const name = Buffer.from(entry.name, 'utf8');
		const data = entry.data;
		const crc = crc32(data);
		const packed = deflateRawSync(data, { level: 9 });
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6); // UTF-8 names
		local.writeUInt16LE(8, 8); // deflate
		local.writeUInt16LE(0, 10);
		local.writeUInt16LE(0, 12);
		local.writeUInt32LE(crc, 14);
		// Local header: compressed size first, then uncompressed.
		local.writeUInt32LE(packed.length, 18);
		local.writeUInt32LE(data.length, 22);
		local.writeUInt16LE(name.length, 26);
		local.writeUInt16LE(0, 28);
		chunks.push(local, name, packed);
		const record = Buffer.alloc(46);
		record.writeUInt32LE(0x02014b50, 0);
		record.writeUInt16LE(20, 4);
		record.writeUInt16LE(20, 6);
		record.writeUInt16LE(0x0800, 8);
		record.writeUInt16LE(8, 10);
		record.writeUInt32LE(crc, 16);
		record.writeUInt32LE(packed.length, 20);
		record.writeUInt32LE(data.length, 24);
		record.writeUInt16LE(name.length, 28);
		record.writeUInt32LE(offset, 42);
		central.push(Buffer.concat([record, name]));
		offset += local.length + name.length + packed.length;
	}
	const directory = Buffer.concat(central);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(entries.length, 8);
	end.writeUInt16LE(entries.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...chunks, directory, end]);
}

// ---- Markdown → WordprocessingML ------------------------------------------
function escapeXml(text) {
	return String(text)
		.replace(/&/gu, '&amp;')
		.replace(/</gu, '&lt;')
		.replace(/>/gu, '&gt;')
		.replace(/"/gu, '&quot;');
}

/** One run; `style` carries size/bold/font decisions. */
function run(text, style = {}) {
	const properties = [];
	if (style.bold === true) properties.push('<w:b/>');
	if (style.italic === true) properties.push('<w:i/>');
	if (style.size !== undefined) properties.push(`<w:sz w:val="${style.size}"/><w:szCs w:val="${style.size}"/>`);
	if (style.font !== undefined) properties.push(`<w:rFonts w:ascii="${style.font}" w:hAnsi="${style.font}" w:cs="${style.font}"/>`);
	const rPr = properties.length === 0 ? '' : `<w:rPr>${properties.join('')}</w:rPr>`;
	return `<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
}

function paragraph(text, style = {}) {
	const spacing = [];
	if (style.before !== undefined) spacing.push(`<w:spacing w:before="${style.before}" w:after="${style.after ?? 60}"/>`);
	const pPr = spacing.length === 0 ? '' : `<w:pPr>${spacing.join('')}</w:pPr>`;
	return `<w:p>${pPr}${run(text, style)}</w:p>`;
}

/** Inline `**bold**` / `` `code` `` become separate runs; nothing is dropped. */
export function inlineRuns(text, base = {}) {
	const parts = String(text).split(/(\*\*[^*]+\*\*|`[^`]+`)/u);
	const runs = [];
	for (const part of parts) {
		if (part === '') continue;
		if (/^\*\*[^*]+\*\*$/u.test(part)) runs.push(run(part.slice(2, -2), { ...base, bold: true }));
		else if (/^`[^`]+`$/u.test(part)) runs.push(run(part.slice(1, -1), { ...base, font: 'Consolas' }));
		else runs.push(run(part, base));
	}
	return runs.join('');
}

function paragraphRich(text, style = {}) {
	const spacing = style.before === undefined ? '' : `<w:pPr><w:spacing w:before="${style.before}" w:after="${style.after ?? 60}"/></w:pPr>`;
	return `<w:p>${spacing}${inlineRuns(text, style)}</w:p>`;
}

/**
 * Turn the note body into a DOCX buffer.
 *
 * @param {string} markdown
 * @param {{title?:string}} [options]
 * @returns {Buffer}
 */
export function markdownToDocx(markdown, options = {}) {
	return buildZip(docxParts(markdown, options));
}

/**
 * The XML parts of one DOCX, exposed separately so tests can read them.
 *
 * @returns {{name:string, data:Buffer}[]}
 */
export function docxParts(markdown, options = {}) {
	const lines = String(markdown ?? '').split(/\r?\n/u);
	const body = [];
	let fenced = false;
	const title = typeof options.title === 'string' && options.title.trim() !== '' ? options.title.trim() : '';

	if (title !== '') body.push(`<w:p><w:pPr><w:spacing w:after="180"/></w:pPr>${run(title, { bold: true, size: 36 })}</w:p>`);

	for (const line of lines) {
		if (/^[ \t]*(```|~~~)/u.test(line)) {
			fenced = !fenced;
			continue;
		}
		if (fenced) {
			body.push(paragraph(line === '' ? ' ' : line, { font: 'Consolas', size: 18 }));
			continue;
		}
		if (line.trim() === '') continue;
		const heading = /^(#{1,6})[ \t]+(.*)$/u.exec(line);
		if (heading !== null) {
			const level = heading[1].length;
			const size = level <= 1 ? 30 : level === 2 ? 26 : 23;
			body.push(`<w:p><w:pPr><w:spacing w:before="240" w:after="80"/></w:pPr>${run(heading[2], { bold: true, size })}</w:p>`);
			continue;
		}
		const bullet = /^[ \t]*[-*+][ \t]+(.*)$/u.exec(line);
		if (bullet !== null) {
			body.push(paragraphRich('• ' + bullet[1], { before: 0 }));
			continue;
		}
		const ordered = /^[ \t]*(\d+)[.)][ \t]+(.*)$/u.exec(line);
		if (ordered !== null) {
			body.push(paragraphRich(ordered[1] + '. ' + ordered[2], { before: 0 }));
			continue;
		}
		const quote = /^[ \t]*>[ \t]?(.*)$/u.exec(line);
		if (quote !== null) {
			body.push(paragraphRich(quote[1], { italic: true, before: 0 }));
			continue;
		}
		if (/^[ \t]*\|.*\|[ \t]*$/u.test(line) || /^[ \t]*[-: ]+\|[-\s|:]*$/u.test(line)) {
			body.push(paragraph(line.trim(), { font: 'Consolas', size: 18 }));
			continue;
		}
		if (/^[ \t]*([-*_]){3,}[ \t]*$/u.test(line)) continue;
		body.push(paragraphRich(line, { before: 0 }));
	}

	return [
		{
			name: '[Content_Types].xml',
			data: Buffer.from(
				`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
				'utf8'
			)
		},		{
			name: '_rels/.rels',
			data: Buffer.from(
				`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
				'utf8'
			)
		},
		{
			name: 'word/document.xml',
			data: Buffer.from(
				`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`,
				'utf8'
			)
		}
	];
}
