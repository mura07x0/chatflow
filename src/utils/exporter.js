(function() {

// src/utils/exporter.js
// Export chat history to TXT, Markdown, or DOCX.
// 
// THE FIX: content scripts cannot reliably trigger downloads via <a> click.
// Instead we: build the file content here → convert to base64 → send to
// background worker → worker calls chrome.downloads.download() with a
// data: URL. This is the only approach that works in MV3 content scripts.

const log = () => window.__chatflow_logger;

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatDate(ts) {
  return new Date(ts || Date.now()).toLocaleString();
}

function sanitize(text) {
  return (text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
}

function escapeXml(str) {
  return (str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Convert Uint8Array to base64 string
function uint8ToBase64(bytes) {
  let binary = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

// ─── Send to background worker for download ───────────────────────────────────

function triggerDownload(base64data, mimeType, filename) {
  const dataUrl = `data:${mimeType};base64,${base64data}`;
  chrome.runtime.sendMessage({
    type: 'DOWNLOAD_FILE',
    payload: { dataUrl, filename }
  }, (response) => {
    if (chrome.runtime.lastError) {
      log()?.error('Download message failed:', chrome.runtime.lastError);
      // Fallback: try blob download directly
      try {
        const binary = atob(base64data);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click();
        setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 2000);
      } catch(e) {
        log()?.error('Fallback download also failed:', e);
      }
    } else {
      log()?.info('Download triggered:', filename);
    }
  });
}

// ─── Gather all messages (live + IndexedDB) ───────────────────────────────────

async function gatherMessages() {
  const store = window.__chatflow_msgstore;
  if (!store) return [];

  // Pull evicted messages from IndexedDB
  const evicted = await window.__chatflow_storage?.getMessages(store.chatId) ?? [];
  const evictedMap = new Map(evicted.map(m => [m.messageId, m]));

  return store.index
    .map((entry, idx) => {
      const live   = store.getMessage(entry.messageId);
      const stored = evictedMap.get(entry.messageId);
      const text   = (live && live.text) || (stored && stored.text) || entry.textPreview || '';
      if (!text.trim()) return null;

      // If role is unknown, use index parity: even index = user, odd = assistant
      // (conversations always start with user message at index 0)
      var role = entry.role;
      if (!role || role === 'unknown') {
        role = idx % 2 === 0 ? 'user' : 'assistant';
      }

      return {
        messageId: entry.messageId,
        role:      role,
        text:      text,
        timestamp: entry.timestamp
      };
    })
    .filter(Boolean);
}

function getChatTitle() {
  const p = window.__chatflow_platform;
  const platformName = p ? p.name : 'AI Chat';
  return (document.title || platformName + ' Export')
    .replace(' - ChatGPT', '')
    .replace(' | ChatGPT', '')
    .replace(' - Claude', '')
    .replace(' - Gemini', '')
    .replace(' - Grok', '')
    .replace(' | Grok', '')
    .trim() || (platformName + ' Export');
}

// ─── TXT ──────────────────────────────────────────────────────────────────────

function buildTXT(messages, title) {
  const sep  = '─'.repeat(60);
  const lines = [];

  lines.push(`╔${'═'.repeat(62)}╗`);
  lines.push(`║  ${title.slice(0, 59).padEnd(60)}║`);
  lines.push(`║  Exported: ${formatDate().padEnd(52)}║`);
  lines.push(`║  Messages: ${String(messages.length).padEnd(52)}║`);
  lines.push(`╚${'═'.repeat(62)}╝`);
  lines.push('');

  messages.forEach((msg, i) => {
    const platformName = (window.__chatflow_platform?.name || 'AI').toUpperCase();
    const role = msg.role === 'user' ? '[ YOU ]' : msg.role === 'assistant' ? `[ ${platformName} ]` : '[ MESSAGE ]';
    lines.push(`${role}  (${i + 1}/${messages.length})  ${msg.timestamp ? formatDate(msg.timestamp) : ''}`);
    lines.push(sep);
    lines.push(sanitize(msg.text));
    lines.push('');
  });

  lines.push(sep);
  lines.push(`End of export — ${messages.length} messages — ChatFlow`);

  // UTF-8 BOM + content
  const encoder = new TextEncoder();
  const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
  const body = encoder.encode(lines.join('\n'));
  const out = new Uint8Array(bom.length + body.length);
  out.set(bom); out.set(body, bom.length);
  return out;
}

// ─── Markdown ─────────────────────────────────────────────────────────────────

function buildMarkdown(messages, title) {
  const lines = [
    `# ${title}`,
    `> Exported ${formatDate()} · ${messages.length} messages · ChatFlow`,
    ''
  ];

  messages.forEach((msg, i) => {
    const pName = window.__chatflow_platform?.name || 'AI';
    const role = msg.role === 'user' ? '**You**' : msg.role === 'assistant' ? ('**' + pName + '**') : '**Message**';
    lines.push(`### ${role}`);
    if (msg.timestamp) lines.push(`*${formatDate(msg.timestamp)}*`);
    lines.push('');
    lines.push(sanitize(msg.text));
    lines.push('');
    if (i < messages.length - 1) { lines.push('---'); lines.push(''); }
  });

  const encoder = new TextEncoder();
  return encoder.encode(lines.join('\n'));
}

// ─── DOCX ─────────────────────────────────────────────────────────────────────

function buildDOCX(messages, title) {
  // Convert plain text + basic markdown to Word XML paragraphs
  function inlineRuns(text) {
    const parts = [];
    const re = /(\*\*(.+?)\*\*|\*(.+?)\*|`(.+?)`|([^*`\n]+))/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[2] != null) {
        parts.push(`<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${escapeXml(m[2])}</w:t></w:r>`);
      } else if (m[3] != null) {
        parts.push(`<w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">${escapeXml(m[3])}</w:t></w:r>`);
      } else if (m[4] != null) {
        parts.push(`<w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:color w:val="BE185D"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">${escapeXml(m[4])}</w:t></w:r>`);
      } else if (m[5] != null) {
        parts.push(`<w:r><w:t xml:space="preserve">${escapeXml(m[5])}</w:t></w:r>`);
      }
    }
    return parts.join('') || `<w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`;
  }

  function textToParas(text) {
    const lines = sanitize(text).split('\n');
    const out = [];
    let inCode = false, codeLines = [], codeLang = '';

    for (const line of lines) {
      if (line.startsWith('```')) {
        if (!inCode) { inCode = true; codeLang = line.slice(3).trim(); codeLines = []; }
        else {
          inCode = false;
          if (codeLang) {
            out.push(`<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="1E1F22"/><w:spacing w:after="0"/><w:ind w:left="360"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="18"/><w:color w:val="9DA5B4"/></w:rPr><w:t>${escapeXml(codeLang)}</w:t></w:r></w:p>`);
          }
          for (const cl of codeLines) {
            out.push(`<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="1E1F22"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:left="360"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/><w:color w:val="ABB2BF"/></w:rPr><w:t xml:space="preserve">${escapeXml(cl||' ')}</w:t></w:r></w:p>`);
          }
          out.push(`<w:p><w:pPr><w:spacing w:after="80"/></w:pPr></w:p>`);
          codeLines = [];
        }
        continue;
      }
      if (inCode) { codeLines.push(line); continue; }
      if (!line.trim()) { out.push(`<w:p><w:pPr><w:spacing w:after="60"/></w:pPr></w:p>`); continue; }

      const h = line.match(/^(#{1,3})\s+(.*)/);
      if (h) {
        const sz = ['36','28','24'][h[1].length-1];
        out.push(`<w:p><w:pPr><w:spacing w:before="240" w:after="80"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="${sz}"/><w:color w:val="111827"/></w:rPr><w:t xml:space="preserve">${escapeXml(h[2])}</w:t></w:r></w:p>`);
        continue;
      }
      out.push(`<w:p><w:pPr><w:spacing w:after="120"/></w:pPr>${inlineRuns(line)}</w:p>`);
    }
    if (inCode && codeLines.length) {
      for (const cl of codeLines) {
        out.push(`<w:p><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="1E1F22"/><w:spacing w:after="0"/><w:ind w:left="360"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="20"/><w:color w:val="ABB2BF"/></w:rPr><w:t xml:space="preserve">${escapeXml(cl||' ')}</w:t></w:r></w:p>`);
      }
    }
    return out.join('\n');
  }

  // Build message blocks
  const blocks = messages.map((msg, i) => {
    const isUser   = msg.role === 'user';
    const pName2   = window.__chatflow_platform?.name || 'AI';
    const roleText = isUser ? 'You' : (msg.role === 'assistant' ? pName2 : 'Message');
    const color    = isUser ? '1A56DB' : '057A55';
    const bg       = isUser ? 'EFF6FF' : 'F0FDF4';
    const dateStr  = msg.timestamp ? formatDate(msg.timestamp) : '';

    return `
<w:p>
  <w:pPr><w:spacing w:before="320" w:after="60"/><w:shd w:val="clear" w:color="auto" w:fill="${bg}"/><w:ind w:left="200"/></w:pPr>
  <w:r><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${escapeXml(roleText)}</w:t></w:r>
  ${dateStr ? `<w:r><w:rPr><w:color w:val="9CA3AF"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">   ${escapeXml(dateStr)}   ${i+1}/${messages.length}</w:t></w:r>` : ''}
</w:p>
<w:p><w:pPr><w:spacing w:after="0"/><w:shd w:val="clear" w:color="auto" w:fill="${bg}"/><w:ind w:left="200" w:right="200"/></w:pPr></w:p>
${textToParas(msg.text)}
<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4" w:space="1" w:color="E5E7EB"/></w:pBdr><w:spacing w:after="120"/></w:pPr></w:p>`;
  }).join('\n');

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>
<w:p><w:pPr><w:spacing w:before="0" w:after="120"/></w:pPr>
  <w:r><w:rPr><w:b/><w:sz w:val="52"/><w:color w:val="111827"/></w:rPr><w:t>${escapeXml(title)}</w:t></w:r>
</w:p>
<w:p><w:pPr><w:spacing w:after="0"/></w:pPr>
  <w:r><w:rPr><w:color w:val="6B7280"/><w:sz w:val="20"/></w:rPr><w:t xml:space="preserve">Exported ${escapeXml(formatDate())} · ${messages.length} messages · ChatFlow</w:t></w:r>
</w:p>
<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="E5E7EB"/></w:pBdr><w:spacing w:after="240"/></w:pPr></w:p>
${blocks}
<w:sectPr>
  <w:pgSz w:w="11906" w:h="16838"/>
  <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>
</w:sectPr>
</w:body>
</w:document>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault><w:rPr>
      <w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="Arial"/>
      <w:sz w:val="22"/><w:lang w:val="en-US"/>
    </w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
</w:styles>`;

  const settingsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:defaultTabStop w:val="720"/>
</w:settings>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const wordRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>
</Relationships>`;

  // ── Tiny ZIP builder ─────────────────────────────────────────────────────
  const enc = new TextEncoder();

  function crc32(data) {
    if (!crc32._t) {
      crc32._t = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crc32._t[i] = c;
      }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++) crc = crc32._t[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  function u32(n) { return new Uint8Array([n&0xFF,(n>>8)&0xFF,(n>>16)&0xFF,(n>>24)&0xFF]); }
  function u16(n) { return new Uint8Array([n&0xFF,(n>>8)&0xFF]); }

  function buildZip(files) {
    const localEntries = [];
    let offset = 0;

    for (const {name, data} of files) {
      const nameBytes = enc.encode(name);
      const crc = crc32(data);
      const lh = new Uint8Array([
        0x50,0x4B,0x03,0x04, 0x14,0x00, 0x00,0x08, 0x00,0x00,
        0x00,0x00,0x00,0x00,
        ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(nameBytes.length), 0x00,0x00,
        ...nameBytes, ...data
      ]);
      localEntries.push({ lh, nameBytes, crc, size: data.length, offset });
      offset += lh.length;
    }

    const cdParts = localEntries.map(e => new Uint8Array([
      0x50,0x4B,0x01,0x02, 0x1E,0x03, 0x14,0x00, 0x00,0x08, 0x00,0x00,
      0x00,0x00,0x00,0x00,
      ...u32(e.crc), ...u32(e.size), ...u32(e.size),
      ...u16(e.nameBytes.length), 0x00,0x00, 0x00,0x00, 0x00,0x00,
      0x00,0x00, 0x00,0x00,0xA4,0x81,
      ...u32(e.offset), ...e.nameBytes
    ]));

    const cdSize = cdParts.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array([
      0x50,0x4B,0x05,0x06, 0x00,0x00, 0x00,0x00,
      ...u16(files.length), ...u16(files.length),
      ...u32(cdSize), ...u32(offset), 0x00,0x00
    ]);

    const total = offset + cdSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const e of localEntries) { out.set(e.lh, pos); pos += e.lh.length; }
    for (const c of cdParts)       { out.set(c, pos);   pos += c.length; }
    out.set(eocd, pos);
    return out;
  }

  return buildZip([
    { name: '[Content_Types].xml',          data: enc.encode(contentTypes) },
    { name: '_rels/.rels',                  data: enc.encode(rootRels) },
    { name: 'word/document.xml',            data: enc.encode(docXml) },
    { name: 'word/_rels/document.xml.rels', data: enc.encode(wordRels) },
    { name: 'word/styles.xml',              data: enc.encode(stylesXml) },
    { name: 'word/settings.xml',            data: enc.encode(settingsXml) },
  ]);
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

function escapeCSV(str) {
  str = (str || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (str.includes('"') || str.includes(',') || str.includes('\n')) {
    return '"' + str.replace(/"/g, '""') + '"';
  }
  return str;
}

function buildCSV(messages, title) {
  const lines = [];
  lines.push('Index,Role,Message,Tokens,Timestamp');
  const tc = window.__chatflow_tokens;
  messages.forEach((msg, i) => {
    const pName = window.__chatflow_platform?.name || 'AI';
    const role = msg.role === 'user' ? 'You' : msg.role === 'assistant' ? pName : 'Message';
    const tkns = tc ? tc.estimate(msg.text) : '';
    const ts = msg.timestamp ? formatDate(msg.timestamp) : '';
    lines.push([i + 1, escapeCSV(role), escapeCSV(sanitize(msg.text)), tkns, escapeCSV(ts)].join(','));
  });

  const encoder = new TextEncoder();
  const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
  const body = encoder.encode(lines.join('\n'));
  const out = new Uint8Array(bom.length + body.length);
  out.set(bom); out.set(body, bom.length);
  return out;
}

// ─── XLSX (minimal Office Open XML spreadsheet) ──────────────────────────────

function buildXLSX(messages, title) {
  const enc = new TextEncoder();

  function escXml(s) { return escapeXml(s); }

  // Build shared strings
  const pName = window.__chatflow_platform?.name || 'AI';
  const tc = window.__chatflow_tokens;
  const headers = ['#', 'Role', 'Message', 'Tokens', 'Timestamp'];
  const rows = messages.map((msg, i) => {
    const role = msg.role === 'user' ? 'You' : msg.role === 'assistant' ? pName : 'Message';
    const tkns = tc ? String(tc.estimate(msg.text)) : '0';
    const ts = msg.timestamp ? formatDate(msg.timestamp) : '';
    return [String(i + 1), role, sanitize(msg.text), tkns, ts];
  });

  const allStrings = [];
  const stringMap = new Map();
  function addStr(s) {
    if (!stringMap.has(s)) { stringMap.set(s, allStrings.length); allStrings.push(s); }
    return stringMap.get(s);
  }
  headers.forEach(addStr);
  rows.forEach(r => r.forEach(addStr));

  const sst = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${headers.length + rows.length * 5}" uniqueCount="${allStrings.length}">
${allStrings.map(s => `<si><t>${escXml(s)}</t></si>`).join('\n')}
</sst>`;

  // Build sheet
  const colRef = ['A','B','C','D','E'];
  let sheetRows = `<row r="1">${headers.map((h, ci) => `<c r="${colRef[ci]}1" t="s"><v>${addStr(h)}</v></c>`).join('')}</row>\n`;
  rows.forEach((r, ri) => {
    const rn = ri + 2;
    sheetRows += `<row r="${rn}">${r.map((v, ci) => `<c r="${colRef[ci]}${rn}" t="s"><v>${addStr(v)}</v></c>`).join('')}</row>\n`;
  });

  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetData>
${sheetRows}
</sheetData>
</worksheet>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="${escXml(title.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
</Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`;

  // Reuse the ZIP builder from DOCX
  function crc32(data) {
    if (!crc32._t) {
      crc32._t = new Uint32Array(256);
      for (let i = 0; i < 256; i++) {
        let c = i;
        for (let j = 0; j < 8; j++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        crc32._t[i] = c;
      }
    }
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++) crc = crc32._t[(crc ^ data[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }
  function u32(n) { return new Uint8Array([n&0xFF,(n>>8)&0xFF,(n>>16)&0xFF,(n>>24)&0xFF]); }
  function u16(n) { return new Uint8Array([n&0xFF,(n>>8)&0xFF]); }

  function buildZip(files) {
    const localEntries = [];
    let offset = 0;
    for (const {name, data} of files) {
      const nameBytes = enc.encode(name);
      const crc = crc32(data);
      const lh = new Uint8Array([
        0x50,0x4B,0x03,0x04, 0x14,0x00, 0x00,0x08, 0x00,0x00,
        0x00,0x00,0x00,0x00,
        ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(nameBytes.length), 0x00,0x00,
        ...nameBytes, ...data
      ]);
      localEntries.push({ lh, nameBytes, crc, size: data.length, offset });
      offset += lh.length;
    }
    const cdParts = localEntries.map(e => new Uint8Array([
      0x50,0x4B,0x01,0x02, 0x1E,0x03, 0x14,0x00, 0x00,0x08, 0x00,0x00,
      0x00,0x00,0x00,0x00,
      ...u32(e.crc), ...u32(e.size), ...u32(e.size),
      ...u16(e.nameBytes.length), 0x00,0x00, 0x00,0x00, 0x00,0x00,
      0x00,0x00, 0x00,0x00,0xA4,0x81,
      ...u32(e.offset), ...e.nameBytes
    ]));
    const cdSize = cdParts.reduce((s, c) => s + c.length, 0);
    const eocd = new Uint8Array([
      0x50,0x4B,0x05,0x06, 0x00,0x00, 0x00,0x00,
      ...u16(files.length), ...u16(files.length),
      ...u32(cdSize), ...u32(offset), 0x00,0x00
    ]);
    const total = offset + cdSize + eocd.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const e of localEntries) { out.set(e.lh, pos); pos += e.lh.length; }
    for (const c of cdParts)       { out.set(c, pos);   pos += c.length; }
    out.set(eocd, pos);
    return out;
  }

  return buildZip([
    { name: '[Content_Types].xml',       data: enc.encode(contentTypes) },
    { name: '_rels/.rels',               data: enc.encode(rootRels) },
    { name: 'xl/workbook.xml',           data: enc.encode(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', data: enc.encode(wbRels) },
    { name: 'xl/worksheets/sheet1.xml',  data: enc.encode(sheet) },
    { name: 'xl/sharedStrings.xml',      data: enc.encode(sst) },
  ]);
}

// ─── Main export entry point ──────────────────────────────────────────────────

async function exportChat(format) {
  format = format || 'docx';
  if (window.__chatflow_logger) window.__chatflow_logger.info('Export started: ' + format);

  const messages = await gatherMessages();

  // Diagnostic: log role breakdown
  var userCount = 0, asstCount = 0, unkCount = 0;
  for (var di = 0; di < messages.length; di++) {
    if (messages[di].role === 'user') userCount++;
    else if (messages[di].role === 'assistant') asstCount++;
    else unkCount++;
  }
  if (window.__chatflow_logger) window.__chatflow_logger.info('Export roles — user:' + userCount + ' asst:' + asstCount + ' unk:' + unkCount + ' total:' + messages.length);

  if (!messages.length) {
    alert('ChatFlow: no messages found in this chat yet.');
    return;
  }

  const title = getChatTitle();
  const ts    = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const pkey  = (window.__chatflow_platform?.key || 'chat').toLowerCase();

  let bytes, mime, filename;

  if (format === 'txt') {
    bytes    = buildTXT(messages, title);
    mime     = 'text/plain';
    filename = `${pkey}-${ts}.txt`;
  } else if (format === 'markdown') {
    bytes    = buildMarkdown(messages, title);
    mime     = 'text/markdown';
    filename = `${pkey}-${ts}.md`;
  } else if (format === 'csv') {
    bytes    = buildCSV(messages, title);
    mime     = 'text/csv';
    filename = `${pkey}-${ts}.csv`;
  } else if (format === 'xlsx') {
    bytes    = buildXLSX(messages, title);
    mime     = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    filename = `${pkey}-${ts}.xlsx`;
  } else {
    bytes    = buildDOCX(messages, title);
    mime     = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    filename = `${pkey}-${ts}.docx`;
  }

  const base64 = uint8ToBase64(bytes);
  triggerDownload(base64, mime, filename);
  log()?.info(`Export ready: ${filename} (${Math.round(bytes.length / 1024)}KB)`);
}

window.__chatflow_exporter = { exportChat };


})();
