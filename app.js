/* Calendar Event Extractor — all logic runs client-side. */
(function () {
  'use strict';

  /* ---------------------------------------------------------------------
   * 0. Bootstrap third-party libraries (pdf.js + SheetJS) from embedded
   *    base64 payloads, so this file has no external dependencies.
   * ------------------------------------------------------------------- */
  function b64ToBlob(b64, mime) {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'text/javascript' });
  }

  function loadScriptFromBlob(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const s = document.createElement('script');
      s.src = url;
      s.onload = () => resolve(url);
      s.onerror = (e) => reject(new Error('Failed to load embedded library'));
      document.head.appendChild(s);
    });
  }

  let pdfWorkerBlobUrl = null;

  async function bootLibraries() {
    const pdfjsB64 = document.getElementById('lib-pdfjs-b64').textContent.trim();
    const xlsxB64 = document.getElementById('lib-xlsx-b64').textContent.trim();
    const workerB64 = document.getElementById('lib-pdfworker-b64').textContent.trim();

    const pdfjsBlob = b64ToBlob(pdfjsB64, 'text/javascript');
    const xlsxBlob = b64ToBlob(xlsxB64, 'text/javascript');
    const workerBlob = b64ToBlob(workerB64, 'text/javascript');
    pdfWorkerBlobUrl = URL.createObjectURL(workerBlob);

    await Promise.all([
      loadScriptFromBlob(pdfjsBlob),
      loadScriptFromBlob(xlsxBlob),
    ]);

    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerBlobUrl;
    }
  }

  /* ---------------------------------------------------------------------
   * 1. Date / time parsing helpers
   * ------------------------------------------------------------------- */
  const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, sept:9, oct:10, nov:11, dec:12 };

  const WEEKDAY_PREFIX_RE = /^(mon(day)?|tue(s|sday)?|wed(s|nesday)?|thu(r|rs|rsday)?|fri(day)?|sat(urday)?|sun(day)?)\.?,?\s+/i;

  function parseDateFlexible(raw) {
    if (!raw) return null;
    let s = String(raw).trim();
    s = s.replace(WEEKDAY_PREFIX_RE, ''); // strip leading weekday name only (not arbitrary words)
    let m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (m) {
      let year = parseInt(m[3], 10);
      if (m[3].length <= 2) year += (year < 70 ? 2000 : 1900);
      return { y: year, mo: parseInt(m[1], 10), d: parseInt(m[2], 10) };
    }
    m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return { y: +m[1], mo: +m[2], d: +m[3] };
    m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/);
    if (m) {
      const key = m[1].toLowerCase();
      const mon = MONTHS[key] || MONTHS[key.slice(0, 3)];
      if (mon) return { y: +m[3], mo: mon, d: +m[2] };
    }
    m = s.match(/^([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?$/);
    if (m) {
      const key = m[1].toLowerCase();
      const mon = MONTHS[key] || MONTHS[key.slice(0, 3)];
      if (mon) return { y: new Date().getFullYear(), mo: mon, d: +m[2] };
    }
    // Deliberately no generic `new Date(s)` fallback here: JS's built-in date
    // parser is wildly permissive/inconsistent on non-standard strings (e.g.
    // it happily parses "Week 1" as 2001-01-01), which produces silent wrong
    // dates instead of a clean "not a date". Every real format we support is
    // handled explicitly above.
    return null;
  }

  function parseTimeFlexible(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    let m = s.match(/(\d{1,2}):(\d{2})\s*([AaPp])\.?[Mm]?\.?/);
    if (m) {
      let h = parseInt(m[1], 10);
      const min = parseInt(m[2], 10);
      const ap = m[3].toLowerCase();
      if (ap === 'p' && h !== 12) h += 12;
      if (ap === 'a' && h === 12) h = 0;
      return { h, min };
    }
    m = s.match(/^(\d{1,2}):(\d{2})$/);
    if (m) return { h: +m[1], min: +m[2] };
    return null;
  }

  const DATE_SEARCH_RE = /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2}|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4})\b/;
  const TIME_SEARCH_RE = /\b\d{1,2}:\d{2}\s*[AaPp]\.?[Mm]?\.?\b/;

  function findDateTimeInText(text) {
    const dateM = text.match(DATE_SEARCH_RE);
    const timeM = text.match(TIME_SEARCH_RE);
    const date = dateM ? parseDateFlexible(dateM[0]) : null;
    const time = timeM ? parseTimeFlexible(timeM[0]) : null;
    let remainder = text;
    if (dateM) remainder = remainder.replace(dateM[0], ' ');
    if (timeM) remainder = remainder.replace(timeM[0], ' ');
    remainder = remainder.replace(WEEKDAY_PREFIX_RE, '');
    remainder = remainder.replace(/[-–—:]\s*$/, '');
    remainder = remainder.replace(/\s{2,}/g, ' ').trim();
    return { date, time, title: remainder };
  }

  function addMinutes(h, min, mins) {
    let total = h * 60 + min + mins;
    total = ((total % 1440) + 1440) % 1440;
    return { h: Math.floor(total / 60), min: total % 60 };
  }

  function addDaysYMD(y, mo, d, days) {
    const dt = new Date(Date.UTC(y, mo - 1, d));
    dt.setUTCDate(dt.getUTCDate() + days);
    return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }

  const pad2 = (n) => String(n).padStart(2, '0');

  /* ---------------------------------------------------------------------
   * 2. Source extraction: PDF / spreadsheet / HTML / plain text
   *    -> everything normalizes to `rows`: an array of string[] (cells)
   * ------------------------------------------------------------------- */

  // --- PDF: reconstruct table rows from positioned text items ---
  async function extractPdfRows(arrayBuffer) {
    const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
    const allItems = [];
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      for (const item of content.items) {
        if (!item.str || !item.str.trim()) continue;
        allItems.push({ page: p, x: item.transform[4], y: item.transform[5], str: item.str });
      }
    }
    if (!allItems.length) return [];

    const sorted = allItems.slice().sort((a, b) => a.page - b.page || b.y - a.y || a.x - b.x);
    const fineTol = 2;
    const fineLines = [];
    let cur = null;
    for (const it of sorted) {
      if (cur && cur.page === it.page && Math.abs(it.y - cur.y) <= fineTol) {
        cur.items.push(it);
      } else {
        cur = { page: it.page, y: it.y, items: [it] };
        fineLines.push(cur);
      }
    }
    fineLines.forEach((l) => l.items.sort((a, b) => a.x - b.x));

    const gaps = [];
    for (let i = 1; i < fineLines.length; i++) {
      if (fineLines[i].page === fineLines[i - 1].page) {
        gaps.push(fineLines[i - 1].y - fineLines[i].y);
      }
    }

    function otsuThreshold(values) {
      const sortedV = values.slice().sort((a, b) => a - b);
      const uniq = [...new Set(sortedV.map((v) => Math.round(v * 4) / 4))];
      if (uniq.length < 2) return Infinity;
      const total = sortedV.length;
      let bestT = uniq[0], bestScore = -Infinity;
      for (let i = 0; i < uniq.length - 1; i++) {
        const t = (uniq[i] + uniq[i + 1]) / 2;
        const c1 = sortedV.filter((v) => v <= t);
        const c2 = sortedV.filter((v) => v > t);
        if (!c1.length || !c2.length) continue;
        const w1 = c1.length / total, w2 = c2.length / total;
        const m1 = c1.reduce((a, b) => a + b, 0) / c1.length;
        const m2 = c2.reduce((a, b) => a + b, 0) / c2.length;
        const score = w1 * w2 * (m1 - m2) ** 2;
        if (score > bestScore) { bestScore = score; bestT = t; }
      }
      return bestT;
    }

    const rowGapThreshold = gaps.length < 3 ? Infinity : otsuThreshold(gaps);

    const rows = [];
    let rowCur = null;
    for (const l of fineLines) {
      if (rowCur && rowCur.page === l.page && (rowCur.y - l.y) <= rowGapThreshold) {
        rowCur.items.push(...l.items);
        rowCur.y = l.y;
      } else {
        rowCur = { page: l.page, y: l.y, items: l.items.slice() };
        rows.push(rowCur);
      }
    }
    rows.forEach((r) => r.items.sort((a, b) => a.x - b.x));

    // Column anchors via global x clustering
    const allX = [];
    rows.forEach((r) => r.items.forEach((it) => allX.push(it.x)));
    allX.sort((a, b) => a - b);
    const clusterGap = 15;
    const clusters = [];
    for (const x of allX) {
      if (!clusters.length || x - clusters[clusters.length - 1].max > clusterGap) {
        clusters.push({ max: x, xs: [x] });
      } else {
        clusters[clusters.length - 1].max = x;
        clusters[clusters.length - 1].xs.push(x);
      }
    }
    const anchors = clusters.map((c) => c.xs.reduce((a, b) => a + b, 0) / c.xs.length).sort((a, b) => a - b);

    let cellRows = rows.map((r) => {
      const cells = new Array(anchors.length).fill('');
      r.items.forEach((it) => {
        let bestIdx = 0, bestDist = Infinity;
        anchors.forEach((a, idx) => { const d = Math.abs(it.x - a); if (d < bestDist) { bestDist = d; bestIdx = idx; } });
        cells[bestIdx] = (cells[bestIdx] ? cells[bestIdx] + ' ' : '') + it.str;
      });
      return cells.map((c) => c.trim());
    }).filter((r) => r.some((c) => c));

    const keepCol = new Array(anchors.length).fill(false);
    cellRows.forEach((r) => r.forEach((c, i) => { if (c) keepCol[i] = true; }));
    cellRows = cellRows.map((r) => r.filter((c, i) => keepCol[i]));

    return cellRows;
  }

  // --- Spreadsheet (xlsx/xls/csv) via SheetJS ---
  function readWorkbook(data, isText) {
    return window.XLSX.read(data, { type: isText ? 'string' : 'array' });
  }
  function sheetToRows(workbook, sheetName) {
    const ws = workbook.Sheets[sheetName];
    const aoa = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
    return aoa.map((r) => r.map((c) => (c === null || c === undefined ? '' : String(c).trim())))
      .filter((r) => r.some((c) => c));
  }

  // --- HTML tables (pasted or uploaded .html) ---
  function extractHtmlRows(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, 'text/html');
    const tables = Array.from(doc.querySelectorAll('table'));
    if (!tables.length) return null;
    let best = tables[0], bestCount = -1;
    tables.forEach((t) => {
      const n = t.querySelectorAll('tr').length;
      if (n > bestCount) { bestCount = n; best = t; }
    });
    const rows = Array.from(best.querySelectorAll('tr')).map((tr) =>
      Array.from(tr.querySelectorAll('td,th')).map((td) => td.textContent.replace(/\s+/g, ' ').trim())
    ).filter((r) => r.some((c) => c));
    return rows.length ? rows : null;
  }

  // --- Plain text paste (no table structure) ---
  function extractPlainTextRows(text) {
    let lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length);
    if (!lines.length) return [];

    // Try tab-delimited
    if (lines.filter((l) => l.includes('\t')).length >= lines.length * 0.6) {
      return lines.map((l) => l.split('\t').map((c) => c.trim()));
    }
    // Try 2+ space delimited (common for copy/pasted tables)
    const multiSpace = lines.map((l) => l.split(/ {2,}/).map((c) => c.trim()).filter((c) => c.length));
    const colCounts = multiSpace.map((r) => r.length);
    const modeCol = colCounts.sort((a, b) =>
      colCounts.filter((v) => v === a).length - colCounts.filter((v) => v === b).length
    ).pop();
    if (modeCol > 1 && colCounts.filter((c) => c === modeCol).length >= lines.length * 0.5) {
      return multiSpace;
    }

    // Fallback: one cell per line, merge continuation lines (no date) into previous
    const merged = [];
    for (const line of lines) {
      const hasDate = DATE_SEARCH_RE.test(line);
      if (!hasDate && merged.length) {
        merged[merged.length - 1][0] += ' ' + line;
      } else {
        merged.push([line]);
      }
    }
    return merged;
  }

  /* ---------------------------------------------------------------------
   * 3. Column role detection + mapping UI
   * ------------------------------------------------------------------- */
  const ROLE_LABELS = {
    ignore: 'Ignore',
    date: 'Date',
    time_start: 'Time (start)',
    time_end: 'Time (end)',
    title: 'Title',
    location: 'Location',
    description: 'Description',
    home: 'Home / Team A',
    away: 'Away / Team B',
  };
  const KEYWORD_MAP = [
    ['home', ['home']],
    ['away', ['away', 'opponent', 'visitor']],
    ['date', ['date', 'day']],
    ['time_end', ['end time', 'end', 'finish', 'to']],
    ['time_start', ['time', 'start time', 'start', 'when']],
    ['title', ['title', 'event', 'summary', 'subject', 'name', 'activity']],
    ['location', ['location', 'venue', 'place', 'where', 'address', 'field', 'court', 'room']],
    ['description', ['description', 'notes', 'note', 'details', 'comment']],
  ];

  function guessHeaderRow(rows) {
    // Look at the first few rows; the one with the most keyword hits (and
    // that doesn't itself look like a data row) is treated as the header.
    let bestIdx = -1, bestScore = 0;
    const scanLimit = Math.min(rows.length, 25);
    for (let i = 0; i < scanLimit; i++) {
      const row = rows[i];
      const looksLikeData = row.some((c) => parseDateFlexible(c) || parseTimeFlexible(c));
      if (looksLikeData) continue;
      let score = 0;
      row.forEach((c) => {
        const lc = c.toLowerCase().trim();
        for (const [, kws] of KEYWORD_MAP) {
          if (kws.some((k) => lc === k || lc.includes(k))) { score++; break; }
        }
      });
      if (score > bestScore) { bestScore = score; bestIdx = i; }
    }
    return bestScore >= 2 ? bestIdx : -1;
  }

  function guessRoleForHeader(label) {
    const lc = (label || '').toLowerCase().trim();
    if (!lc) return 'ignore';
    for (const [role, kws] of KEYWORD_MAP) {
      if (kws.some((k) => lc === k || lc.includes(k))) return role;
    }
    return 'ignore';
  }

  function guessRoleByContent(rows, colIdx) {
    const sample = rows.slice(0, Math.min(rows.length, 8)).map((r) => r[colIdx] || '');
    const nonEmpty = sample.filter((s) => s.trim());
    if (!nonEmpty.length) return 'ignore';
    const dateHits = nonEmpty.filter((s) => parseDateFlexible(s)).length;
    const timeHits = nonEmpty.filter((s) => parseTimeFlexible(s)).length;
    if (dateHits / nonEmpty.length >= 0.6) return 'date';
    if (timeHits / nonEmpty.length >= 0.6) return 'time_start';
    return null;
  }

  /* ---------------------------------------------------------------------
   * 4. ICS generation
   * ------------------------------------------------------------------- */
  function escapeICS(s) {
    return String(s || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\n/g, '\\n');
  }

  function foldLine(line) {
    if (line.length <= 75) return line;
    let result = '';
    let i = 0;
    let first = true;
    while (i < line.length) {
      const chunkLen = first ? 75 : 74;
      result += (first ? '' : '\r\n ') + line.slice(i, i + chunkLen);
      i += chunkLen;
      first = false;
    }
    return result;
  }

  function formatUTCStamp(dt) {
    return dt.getUTCFullYear() + pad2(dt.getUTCMonth() + 1) + pad2(dt.getUTCDate()) + 'T' +
      pad2(dt.getUTCHours()) + pad2(dt.getUTCMinutes()) + pad2(dt.getUTCSeconds()) + 'Z';
  }

  function buildICS(events, tzid) {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Calendar Event Extractor//EN', 'CALSCALE:GREGORIAN'];
    const now = new Date();
    events.forEach((ev, idx) => {
      lines.push('BEGIN:VEVENT');
      lines.push('UID:' + Date.now() + '-' + idx + '-' + Math.random().toString(36).slice(2) + '@calendar-extractor.local');
      lines.push('DTSTAMP:' + formatUTCStamp(now));
      if (ev.allDay) {
        lines.push('DTSTART;VALUE=DATE:' + ev.startYMD);
        lines.push('DTEND;VALUE=DATE:' + ev.endYMD);
      } else {
        lines.push('DTSTART;TZID=' + tzid + ':' + ev.startLocal);
        lines.push('DTEND;TZID=' + tzid + ':' + ev.endLocal);
      }
      lines.push('SUMMARY:' + escapeICS(ev.title || 'Untitled event'));
      if (ev.location) lines.push('LOCATION:' + escapeICS(ev.location));
      if (ev.description) lines.push('DESCRIPTION:' + escapeICS(ev.description));
      lines.push('END:VEVENT');
    });
    lines.push('END:VCALENDAR');
    return lines.map(foldLine).join('\r\n') + '\r\n';
  }

  /* ---------------------------------------------------------------------
   * 5. App state + wiring
   * ------------------------------------------------------------------- */
  const state = {
    rows: [],            // data rows (array of string[]), header excluded
    headerLabels: null,  // string[] or null
    roles: [],            // role per column
    sourceName: 'calendar-events',
    workbook: null,
  };

  const $ = (id) => document.getElementById(id);

  function setStatus(elId, msg, cls) {
    const el = $(elId);
    el.textContent = msg || '';
    el.className = 'status-line' + (cls ? ' ' + cls : '');
  }

  function showLoading(msg) {
    $('loadingText').textContent = msg || 'Working…';
    $('loadingOverlay').classList.add('active');
  }
  function hideLoading() {
    $('loadingOverlay').classList.remove('active');
  }

  function normalizeRows(rows) {
    // Pad all rows to the same width, drop fully empty rows/cols.
    const maxLen = rows.reduce((m, r) => Math.max(m, r.length), 0);
    let padded = rows.map((r) => {
      const copy = r.slice();
      while (copy.length < maxLen) copy.push('');
      return copy;
    }).filter((r) => r.some((c) => c && c.trim()));
    const keep = new Array(maxLen).fill(false);
    padded.forEach((r) => r.forEach((c, i) => { if (c && c.trim()) keep[i] = true; }));
    padded = padded.map((r) => r.filter((c, i) => keep[i]));
    return padded;
  }

  function ingestRows(rows, sourceName) {
    rows = normalizeRows(rows);
    if (!rows.length) {
      setStatus('inputStatus', 'No rows of data were found in that source.', 'err');
      return;
    }
    const headerIdx = guessHeaderRow(rows);
    let headerLabels = null;
    let dataRows = rows;
    if (headerIdx >= 0) {
      headerLabels = rows[headerIdx];
      dataRows = rows.slice(headerIdx + 1);
    }
    state.rows = dataRows;
    state.headerLabels = headerLabels;
    state.sourceName = sourceName || 'calendar-events';

    const colCount = dataRows.reduce((m, r) => Math.max(m, r.length), headerLabels ? headerLabels.length : 0);
    const roles = [];
    for (let i = 0; i < colCount; i++) {
      let role = headerLabels ? guessRoleForHeader(headerLabels[i]) : 'ignore';
      if (role === 'ignore') {
        const contentGuess = guessRoleByContent(dataRows, i);
        if (contentGuess) role = contentGuess;
      }
      roles.push(role);
    }
    // If nothing got tagged 'title', pick the longest average text column that isn't already used.
    // Skip this when Home/Away columns are both present — that combination already
    // produces a good title on its own, so don't let a stray column hijack it.
    const hasHomeAway = roles.includes('home') && roles.includes('away');
    if (!roles.includes('title') && !hasHomeAway) {
      let bestIdx = -1, bestLen = 0;
      for (let i = 0; i < colCount; i++) {
        if (roles[i] !== 'ignore') continue;
        const avgLen = dataRows.reduce((s, r) => s + (r[i] || '').length, 0) / Math.max(dataRows.length, 1);
        if (avgLen > bestLen) { bestLen = avgLen; bestIdx = i; }
      }
      if (bestIdx >= 0) roles[bestIdx] = 'title';
    }
    state.roles = roles;

    renderMappingTable();
    $('mappingCard').classList.remove('hidden');
    $('previewCard').classList.add('hidden');
    setStatus('inputStatus', `Found ${dataRows.length} row(s) across ${colCount} column(s).`, 'ok');
    $('mappingCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderMappingTable() {
    const table = $('mappingTable');
    const colCount = state.roles.length;
    const sampleRows = state.rows.slice(0, 3);

    let html = '<tr><th>Column</th>';
    for (let i = 0; i < colCount; i++) {
      html += `<th>${state.headerLabels ? escapeHtml(state.headerLabels[i] || '(blank)') : 'Column ' + (i + 1)}</th>`;
    }
    html += '</tr><tr><td><strong>Treat as</strong></td>';
    for (let i = 0; i < colCount; i++) {
      html += `<td><select data-col="${i}" class="role-select">`;
      for (const role of Object.keys(ROLE_LABELS)) {
        html += `<option value="${role}" ${state.roles[i] === role ? 'selected' : ''}>${ROLE_LABELS[role]}</option>`;
      }
      html += '</select></td>';
    }
    html += '</tr>';
    sampleRows.forEach((r) => {
      html += '<tr><td class="sample">sample</td>';
      for (let i = 0; i < colCount; i++) {
        html += `<td class="sample">${escapeHtml(r[i] || '')}</td>`;
      }
      html += '</tr>';
    });
    table.innerHTML = html;

    table.querySelectorAll('.role-select').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const col = parseInt(e.target.dataset.col, 10);
        state.roles[col] = e.target.value;
        updateTeamModeVisibility();
      });
    });

    updateTeamModeVisibility();
    $('timezoneInput').value = $('timezoneInput').value || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  }

  function updateTeamModeVisibility() {
    const hasHome = state.roles.includes('home');
    const hasAway = state.roles.includes('away');
    $('teamModeWrap').classList.toggle('hidden', !(hasHome && hasAway));
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // Many league schedule exports prefix team/venue names with an internal
  // numeric ID ("115516 - Gartner Park") and suffix a practice-day note
  // ("(Thurs)") — strip both for a cleaner calendar title.
  function cleanTeamName(s) {
    return String(s || '')
      .replace(/^\d{3,}\s*-\s*/, '')
      .replace(/\s*\((mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?\)\s*$/i, '')
      .trim();
  }

  /* --- Build preview events from mapped rows --- */
  let previewEvents = [];

  function buildPreview() {
    const roles = state.roles;
    const idxOf = (role) => roles.findIndex((r) => r === role);
    const idxAllOf = (role) => roles.map((r, i) => (r === role ? i : -1)).filter((i) => i >= 0);

    const dateIdx = idxOf('date');
    const startIdx = idxOf('time_start');
    const endIdx = idxOf('time_end');
    const titleIdxs = idxAllOf('title');
    const locIdxs = idxAllOf('location');
    const descIdxs = idxAllOf('description');
    const homeIdx = idxOf('home');
    const awayIdx = idxOf('away');
    const myTeam = ($('myTeamInput').value || '').trim().toLowerCase();
    const defaultDuration = Math.max(5, parseInt($('defaultDuration').value, 10) || 60);

    const events = [];
    let skipped = 0;

    state.rows.forEach((row) => {
      // Determine date: explicit column, else search any cell in the row.
      let dateVal = dateIdx >= 0 ? parseDateFlexible(row[dateIdx]) : null;
      let titleFromFreeText = null;
      if (!dateVal) {
        // search whole row text for a date (handles unstructured single-cell rows)
        const rowText = row.join(' ');
        const found = findDateTimeInText(rowText);
        if (found.date) {
          dateVal = found.date;
          titleFromFreeText = found.title;
          if (!row[startIdx] && found.time) row = row.slice(); // no-op, time handled below via found.time
        }
      }
      if (!dateVal) { skipped++; return; }

      let timeVal = startIdx >= 0 ? parseTimeFlexible(row[startIdx]) : null;
      if (!timeVal) {
        const rowText = row.join(' ');
        const found = findDateTimeInText(rowText);
        if (found.time) timeVal = found.time;
      }
      let endTimeVal = endIdx >= 0 ? parseTimeFlexible(row[endIdx]) : null;

      // Title
      let title = '';
      if (homeIdx >= 0 && awayIdx >= 0 && !titleIdxs.length) {
        const homeRaw = row[homeIdx] || '';
        const awayRaw = row[awayIdx] || '';
        const homeVal = cleanTeamName(homeRaw);
        const awayVal = cleanTeamName(awayRaw);
        if (myTeam && homeRaw.toLowerCase().includes(myTeam)) {
          title = 'vs ' + awayVal + ' (Home)';
        } else if (myTeam && awayRaw.toLowerCase().includes(myTeam)) {
          title = 'at ' + homeVal + ' (Away)';
        } else {
          title = homeVal + ' vs ' + awayVal;
        }
      } else if (titleIdxs.length) {
        title = titleIdxs.map((i) => row[i]).filter(Boolean).join(' - ');
      } else if (titleFromFreeText) {
        title = titleFromFreeText;
      } else {
        title = 'Event';
      }

      const location = locIdxs.map((i) => row[i]).filter(Boolean).join(', ');
      const description = descIdxs.map((i) => row[i]).filter(Boolean).join('\n');

      const ev = {
        include: true,
        title, location, description,
        y: dateVal.y, mo: dateVal.mo, d: dateVal.d,
        allDay: !timeVal,
      };
      if (timeVal) {
        ev.sh = timeVal.h; ev.smin = timeVal.min;
        if (endTimeVal) {
          ev.eh = endTimeVal.h; ev.emin = endTimeVal.min;
        } else {
          const end = addMinutes(timeVal.h, timeVal.min, defaultDuration);
          ev.eh = end.h; ev.emin = end.min;
        }
      }
      events.push(ev);
    });

    previewEvents = events;
    renderPreviewTable(skipped);
  }

  function renderPreviewTable(skippedCount) {
    $('previewSummary').innerHTML =
      `<strong>${previewEvents.length}</strong> event(s) ready` +
      (skippedCount ? ` &middot; <span style="color:var(--warn)">${skippedCount} row(s) skipped (no date found)</span>` : '');

    const table = $('previewTable');
    let html = '<tr><th></th><th>Date</th><th>Start</th><th>End</th><th>Title</th><th>Location</th></tr>';
    previewEvents.forEach((ev, i) => {
      const dateStr = `${ev.y}-${pad2(ev.mo)}-${pad2(ev.d)}`;
      const startStr = ev.allDay ? 'All day' : `${pad2(ev.sh)}:${pad2(ev.smin)}`;
      const endStr = ev.allDay ? '' : `${pad2(ev.eh)}:${pad2(ev.emin)}`;
      html += `<tr data-idx="${i}" class="${ev.include ? '' : 'excluded'}">
        <td><input type="checkbox" class="incl-check" data-idx="${i}" ${ev.include ? 'checked' : ''}></td>
        <td><input type="text" class="date-field" data-idx="${i}" value="${escapeHtml(dateStr)}" style="width:100px;"></td>
        <td><input type="text" class="start-field" data-idx="${i}" value="${escapeHtml(startStr)}" style="width:80px;"></td>
        <td><input type="text" class="end-field" data-idx="${i}" value="${escapeHtml(endStr)}" style="width:80px;"></td>
        <td><input type="text" class="title-field" data-idx="${i}" value="${escapeHtml(ev.title)}"></td>
        <td><input type="text" class="loc-field" data-idx="${i}" value="${escapeHtml(ev.location)}"></td>
      </tr>`;
    });
    table.innerHTML = html;

    table.querySelectorAll('.incl-check').forEach((cb) => {
      cb.addEventListener('change', (e) => {
        const i = parseInt(e.target.dataset.idx, 10);
        previewEvents[i].include = e.target.checked;
        e.target.closest('tr').classList.toggle('excluded', !e.target.checked);
      });
    });
    table.querySelectorAll('.title-field').forEach((inp) => {
      inp.addEventListener('input', (e) => { previewEvents[parseInt(e.target.dataset.idx, 10)].title = e.target.value; });
    });
    table.querySelectorAll('.loc-field').forEach((inp) => {
      inp.addEventListener('input', (e) => { previewEvents[parseInt(e.target.dataset.idx, 10)].location = e.target.value; });
    });
    table.querySelectorAll('.date-field').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const parsed = parseDateFlexible(e.target.value.trim());
        if (parsed) {
          const ev = previewEvents[parseInt(e.target.dataset.idx, 10)];
          ev.y = parsed.y; ev.mo = parsed.mo; ev.d = parsed.d;
        }
      });
    });
    table.querySelectorAll('.start-field').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const ev = previewEvents[parseInt(e.target.dataset.idx, 10)];
        const val = e.target.value.trim();
        if (/all\s*day/i.test(val) || !val) { ev.allDay = true; return; }
        const t = parseTimeFlexible(val);
        if (t) { ev.allDay = false; ev.sh = t.h; ev.smin = t.min; }
      });
    });
    table.querySelectorAll('.end-field').forEach((inp) => {
      inp.addEventListener('input', (e) => {
        const ev = previewEvents[parseInt(e.target.dataset.idx, 10)];
        const t = parseTimeFlexible(e.target.value.trim());
        if (t) { ev.eh = t.h; ev.emin = t.min; }
      });
    });

    $('previewCard').classList.remove('hidden');
    $('previewCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function generateIcsFile() {
    const tzid = $('timezoneInput').value.trim() || 'UTC';
    const events = previewEvents.filter((e) => e.include).map((ev) => {
      if (ev.allDay) {
        const end = addDaysYMD(ev.y, ev.mo, ev.d, 1);
        return {
          allDay: true,
          startYMD: `${ev.y}${pad2(ev.mo)}${pad2(ev.d)}`,
          endYMD: `${end.y}${pad2(end.mo)}${pad2(end.d)}`,
          title: ev.title, location: ev.location, description: ev.description,
        };
      }
      return {
        allDay: false,
        startLocal: `${ev.y}${pad2(ev.mo)}${pad2(ev.d)}T${pad2(ev.sh)}${pad2(ev.smin)}00`,
        endLocal: `${ev.y}${pad2(ev.mo)}${pad2(ev.d)}T${pad2(ev.eh)}${pad2(ev.emin)}00`,
        title: ev.title, location: ev.location, description: ev.description,
      };
    });

    if (!events.length) {
      setStatus('previewStatus', 'No events are selected — check at least one row above.', 'err');
      return;
    }

    const ics = buildICS(events, tzid);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    let filename = ($('filenameInput').value || 'calendar-events.ics').trim();
    if (!/\.ics$/i.test(filename)) filename += '.ics';

    const link = $('downloadLink');
    link.href = url;
    link.download = filename;
    link.textContent = '⬇ Download ' + filename;
    $('downloadWrap').classList.remove('hidden');
    setStatus('previewStatus', `${events.length} event(s) ready to download.`, 'ok');

    window._lastIcsText = ics;
  }

  /* ---------------------------------------------------------------------
   * 6. Input handling: file upload, drag/drop, paste
   * ------------------------------------------------------------------- */
  async function handleFile(file) {
    const name = file.name || 'file';
    const ext = (name.split('.').pop() || '').toLowerCase();
    showLoading('Reading ' + name + '…');
    setStatus('inputStatus', '', '');
    try {
      if (ext === 'pdf') {
        const buf = await file.arrayBuffer();
        const rows = await extractPdfRows(buf);
        ingestRows(rows, name.replace(/\.pdf$/i, ''));
      } else if (ext === 'xlsx' || ext === 'xls') {
        const buf = await file.arrayBuffer();
        const wb = readWorkbook(buf, false);
        state.workbook = wb;
        if (wb.SheetNames.length > 1) {
          populateSheetSelect(wb.SheetNames, name);
        } else {
          ingestRows(sheetToRows(wb, wb.SheetNames[0]), name.replace(/\.(xlsx|xls)$/i, ''));
        }
      } else if (ext === 'csv') {
        const text = await file.text();
        const wb = readWorkbook(text, true);
        ingestRows(sheetToRows(wb, wb.SheetNames[0]), name.replace(/\.csv$/i, ''));
      } else if (ext === 'html' || ext === 'htm') {
        const text = await file.text();
        const rows = extractHtmlRows(text);
        if (!rows) { setStatus('inputStatus', 'No table found in that HTML file — try the "Paste text" tab instead.', 'err'); }
        else ingestRows(rows, name.replace(/\.html?$/i, ''));
      } else {
        setStatus('inputStatus', 'Unsupported file type: .' + ext, 'err');
      }
    } catch (err) {
      console.error(err);
      setStatus('inputStatus', 'Could not read that file: ' + err.message, 'err');
    } finally {
      hideLoading();
    }
  }

  function populateSheetSelect(sheetNames, sourceName) {
    const wrap = $('sheetSelectWrap');
    const sel = $('sheetSelect');
    sel.innerHTML = sheetNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
    wrap.classList.remove('hidden');
    sel.onchange = () => ingestRows(sheetToRows(state.workbook, sel.value), sourceName);
    ingestRows(sheetToRows(state.workbook, sheetNames[0]), sourceName);
  }

  function handlePaste() {
    const text = $('pasteArea').value;
    if (!text.trim()) { setStatus('inputStatus', 'Paste something first.', 'err'); return; }
    let rows = null;
    if (/<table[\s>]/i.test(text)) {
      rows = extractHtmlRows(text);
    }
    if (!rows) rows = extractPlainTextRows(text);
    ingestRows(rows, 'pasted-events');
  }

  /* ---------------------------------------------------------------------
   * 7. Wire up DOM events
   * ------------------------------------------------------------------- */
  function initTabs() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
        btn.classList.add('active');
        $('tab-' + btn.dataset.tab).classList.add('active');
      });
    });
  }

  function initDropzone() {
    const dz = $('dropzone');
    const input = $('fileInput');
    dz.addEventListener('click', () => input.click());
    input.addEventListener('change', () => { if (input.files[0]) handleFile(input.files[0]); });
    ['dragenter', 'dragover'].forEach((evt) => dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach((evt) => dz.addEventListener(evt, (e) => { e.preventDefault(); dz.classList.remove('drag'); }));
    dz.addEventListener('drop', (e) => {
      const file = e.dataTransfer.files[0];
      if (file) handleFile(file);
    });
  }

  function init() {
    initTabs();
    initDropzone();
    $('parsePasteBtn').addEventListener('click', handlePaste);
    $('buildPreviewBtn').addEventListener('click', () => {
      buildPreview();
      setStatus('mappingStatus', '', '');
    });
    $('generateIcsBtn').addEventListener('click', generateIcsFile);
    $('copyIcsBtn').addEventListener('click', async () => {
      if (!window._lastIcsText) {
        setStatus('previewStatus', 'Click "Generate .ics file" first.', 'err');
        return;
      }
      try { await navigator.clipboard.writeText(window._lastIcsText); setStatus('previewStatus', 'Copied to clipboard.', 'ok'); }
      catch (e) { setStatus('previewStatus', 'Could not copy automatically — select and copy the generated file text manually.', 'err'); }
    });

    bootLibraries().catch((err) => {
      console.error(err);
      setStatus('inputStatus', 'Warning: PDF/Excel libraries failed to load — text paste will still work. (' + err.message + ')', 'err');
    });
  }

  document.addEventListener('DOMContentLoaded', init);
})();
