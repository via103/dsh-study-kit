const WEEKLY_CHECKBOX = /^(\s*(?:[-*+]|\d+[.)])\s*\[)( |x|X)(\]\s*)(.+?)\s*$/;
const TASK_ISSUED = /^\s*(?:[-*]\s*)?生成\s*[:：]\s*(\d{4}-\d{2}-\d{2})\s*$/;
const TASK_BASIS = /^\s*(?:[-*]\s*)?依据\s*[:：].*?更新于\s*[:：]?\s*(\d{4}-\d{2}-\d{2})\b/;
const ARCHIVE_UPDATED = /^\s*(?:[-*]\s*)?更新于\s*[:：]?\s*(\d{4}-\d{2}-\d{2})\b/;
// Match the planner's four-hour shift in the Host's time zone.
const TASK_LIFETIME_DAYS = 7;
// The planner allows 2,048 bytes per task file, so any valid list fits in this line window.
const TASK_FILE_LINE_LIMIT = 2049;
const TASK_SESSION_LIMIT = 3;
const TASK_PAGES_PER_SESSION = 2;
const TASK_MESSAGES_PER_PAGE = 32;
const TASK_SNAPSHOT_HEADER = '【本周任务·总规划下发】';

// The injected snapshot trims the file. Preserve its content and ignore only line endings and checkbox marks.
export function weeklyTaskVersion(text) {
  return text.replace(/\r\n/g, '\n').trim().split('\n')
    .map(line => line.replace(WEEKLY_CHECKBOX, (match, prefix) =>
      `${prefix} ${match.slice(prefix.length + 1)}`)).join('\n');
}

function weeklyTaskItems(lines) {
  return lines.flatMap((raw, index) => {
    const match = raw.match(WEEKLY_CHECKBOX);
    if (!match) return [];
    const content = match[4];
    const text = plainStudyLine(content) || content;
    const heading = content.match(/^\*\*(.+?)\*\*/u);
    const tail = heading ? content.slice(heading[0].length) : '';
    const separator = tail.match(/^(\s*[（(][^）)]*[）)])?\s*[:：]\s*/u);
    const label = separator ? plainStudyLine(`${heading[1]}${separator[1] ?? ''}`) : text;
    const continuation = [];
    const indent = raw.search(/\S/u);
    for (let next = index + 1; next < lines.length; next++) {
      const line = lines[next];
      if (WEEKLY_CHECKBOX.test(line)) break;
      if (!line.trim()) {
        if (continuation.length) continuation.push('');
        continue;
      }
      if (line.search(/\S/u) <= indent) break;
      continuation.push(plainStudyLine(line));
    }
    const firstDescription = separator ? plainStudyLine(tail.slice(separator[0].length)) : '';
    const description = [firstDescription, ...continuation].join('\n').trim();
    return [{ line: index + 1, raw, text, label, description, checked: match[2] !== ' ' }];
  });
}

export function weeklySnapshotItem(text, itemIndex) {
  return weeklyTaskItems(text.replace(/\r\n/g, '\n').split('\n'))[itemIndex];
}

export function studyDayForTasks(now = Date.now(), timeZone) {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short' });
  return date.format(now - 4 * 60 * 60 * 1000);
}

function taskDayNumber(date) {
  const time = Date.parse(`${date}T00:00:00Z`);
  if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date) return time / 86_400_000;
  return NaN;
}

function weeklyTaskFreshness(task, archiveDate, today) {
  const age = taskDayNumber(today) - taskDayNumber(task.date);
  if (task.partial || !Number.isFinite(age) || age < -1) return 'verify';
  if (age > TASK_LIFETIME_DAYS) return 'expired';
  if (![task.basis, archiveDate].every(date => Number.isFinite(taskDayNumber(date)))) return 'verify';
  return task.basis === archiveDate ? 'current' : 'reissue';
}

export function weeklyTaskRows(entries, mode, today) {
  const archives = new Map(entries.filter(entry => entry.kind === 'feedback').map(entry => [entry.subject, entry.date]));
  const rows = entries.filter(entry => entry.kind === 'task').flatMap(task => {
    const archiveDate = archives.get(task.subject);
    const freshness = weeklyTaskFreshness(task, archiveDate, today);
    if (task.metadataOnly || task.subject === 'netsec-tutor') {
      if (!task.total || (mode === 'pending' && task.checked === task.total)) return [];
      return [{ id: task.id, task, archiveDate, freshness }];
    }
    return task.items.flatMap((item, index) => {
      if (mode === 'pending' && item.checked) return [];
      return [{ id: `${task.id}#${item.line}`, task, item, index, archiveDate, freshness }];
    });
  });
  return rows.sort((a, b) => (mode === 'pending' ? Number(b.freshness === 'current') - Number(a.freshness === 'current') : 0)
    || (b.task.date ?? '').localeCompare(a.task.date ?? '')
    || a.task.subject.localeCompare(b.task.subject)
    || (a.item?.line ?? 0) - (b.item?.line ?? 0));
}

function findWeeklyTaskSnapshot(records, version, itemIndex) {
  for (let index = records.length - 1; index >= 0; index--) {
    const { type, event } = records[index];
    if (type !== 'event' || event.type !== 'user/message' || event.surfaceOp !== 'append') continue;
    const { source, content } = event.data;
    if (source?.kind !== 'plugin:companion-core' || source.plugin !== 'companion-core' || source.form !== 'snapshot') continue;
    const text = content?.length === 1 && content[0].type === 'text' ? content[0].text : '';
    const separator = text.indexOf('\n\n');
    if (separator === -1 || !text.startsWith(TASK_SNAPSHOT_HEADER)) continue;
    const body = text.slice(separator + 2);
    if (weeklyTaskVersion(body) !== version) continue;
    const item = weeklySnapshotItem(body, itemIndex);
    if (item) return { seq: event.seq, time: event.time, raw: item.raw };
  }
  return null;
}

export async function locateWeeklyTask(readEvents, sessionIds, version, itemIndex, signal) {
  let limited = sessionIds.length > TASK_SESSION_LIMIT;
  let denied = false;
  let failed = false;
  for (const sessionId of sessionIds.slice(0, TASK_SESSION_LIMIT)) {
    let beforeSeq;
    let throughSeq;
    for (let page = 0; page < TASK_PAGES_PER_SESSION; page++) {
      signal.throwIfAborted();
      let reply;
      try {
        reply = await readEvents({
          address: { kind: 'session', sessionId }, maxMessages: TASK_MESSAGES_PER_PAGE,
          ...(beforeSeq === undefined ? {} : { beforeSeq, throughSeq }),
        }, signal);
      } catch (error) {
        signal.throwIfAborted();
        failed = true;
        break;
      }
      signal.throwIfAborted();
      if (!reply.ok) {
        if (reply.error.code === 'gateway/forbidden' || reply.error.code === 'gateway/unauthorized') denied = true;
        else failed = true;
        break;
      }
      const { records, cursor, hasMore } = reply.value;
      const match = findWeeklyTaskSnapshot(records, version, itemIndex);
      if (match) return { status: 'found', sessionId, ...match };
      if (!hasMore) break;
      const next = records[0]?.event?.seq;
      if (!Number.isSafeInteger(next) || (beforeSeq !== undefined && next >= beforeSeq)) {
        failed = true;
        break;
      }
      beforeSeq = next;
      throughSeq ??= cursor;
      if (page + 1 === TASK_PAGES_PER_SESSION) limited = true;
    }
  }
  return { status: 'missing', limited, denied, failed };
}

export function coordinationSources(selection, root, folders, bindings = {}) {
  const base = root.endsWith('/') ? root : `${root}/`;
  const notice = {
    kind: 'notice', owner: 'study-planner', path: `${base}变更记录.md`, source: '变更记录.md', limit: 24,
  };
  const englishFolder = folders['english-tutor'];
  const englishNorm = englishFolder ? [studyFile('guideline', 'english-tutor', englishFolder, '单词复习站规范.md', 8)] : [];
  const subjects = Object.entries(folders).filter(([id]) => id !== 'mind-companion');
  const metadataOnly = id => id === 'netsec-tutor' || bindings[id]?.metadataOnly === true;
  const receiptSubjects = subjects.filter(([id]) => !metadataOnly(id));

  function studyFile(kind, subject, folder, name, limit, from) {
    const source = `${folder}/${name}`;
    return { kind, subject, owner: subject, source, path: `${base}${source}`, limit, from, metadataOnly: metadataOnly(subject) };
  }
  function coordinationFiles([subject, folder]) {
    return [
      studyFile('task', subject, folder, '本周任务.md', metadataOnly(subject) ? 32 : TASK_FILE_LINE_LIMIT),
      studyFile('feedback', subject, folder, '学习档案.md', metadataOnly(subject) ? 5 : 80),
    ];
  }
  function receiptFiles(subject, from) {
    const folder = folders[subject];
    if (!folder) return [];
    return [
      studyFile('receipt', subject, folder, '学习档案.md', 80, from),
      studyFile('receipt', subject, folder, '复习提纲.md', 100, from),
    ];
  }

  if (selection === 'operations') return englishNorm;
  if (selection === 'mind-companion' && Object.hasOwn(folders, selection)) {
    return receiptSubjects.map(([subject, folder]) =>
      studyFile('receipt', subject, folder, '学习档案.md', 80, folders[selection]));
  }
  if (Object.hasOwn(folders, selection)) {
    const receipts = selection === 'netsec-tutor'
      ? receiptFiles('python-tutor', folders[selection])
      : metadataOnly(selection) ? [] : receiptFiles(selection);
    return [
      ...coordinationFiles([selection, folders[selection]]), ...receipts,
      ...(selection === 'english-tutor' ? englishNorm : []), notice,
    ];
  }
  if (selection !== 'tutoring' && selection !== 'planning') return [];
  const files = subjects.filter(([id]) => selection !== 'tutoring' || id !== 'competition-coach')
    .flatMap(coordinationFiles);
  return selection === 'tutoring' ? [...files, notice, ...englishNorm] : [...files, notice];
}

function plainStudyLine(line) {
  return line.replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]\n]+)\]\([^)]*\)/g, '$1').trim();
}

function trimStudyLine(line, limit) {
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

function documentDate(lines, pattern, limit = 8) {
  for (const line of lines.slice(0, limit)) {
    const match = line.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function studySectionBullets(lines, heading) {
  const start = lines.findIndex(line => line.trim() === `## ${heading}`);
  if (start < 0) return [];
  const end = lines.findIndex((line, index) => index > start && /^#{1,2}\s/.test(line));
  return lines.slice(start + 1, end < 0 ? lines.length : end).flatMap(line => {
    const match = line.match(/^[-*]\s+(.+)/);
    return match ? [plainStudyLine(match[1])] : [];
  });
}

function feedbackExcerpt(lines) {
  const status = studySectionBullets(lines, '本周任务状态');
  const receipts = status.filter(line => /回执\s*[:：|｜]/u.test(line));
  if (receipts.length) return [...new Set([...receipts, ...status])].slice(0, 2);
  if (status.length) return status.slice(0, 2);
  const topics = studySectionBullets(lines, '已答主题与卡点');
  return topics.map(text => ({ text, monthDay: text.match(/^(?:\d{4}-)?(\d{2}-\d{2})\b/)?.[1] ?? '' }))
    .filter(row => row.monthDay).sort((a, b) => b.monthDay.localeCompare(a.monthDay))
    .slice(0, 2).map(row => row.text);
}

export function parseCoordinationDocument(spec, page) {
  const lines = page.text.split(/\r?\n/);
  const entry = (date, fields = {}, suffix = '') => ({
    kind: spec.kind, subject: spec.subject, source: spec.source, path: spec.path,
    id: `${spec.path}${suffix}`, date, ...fields,
  });

  if (spec.kind === 'notice') {
    return lines.flatMap((line, i) => {
      const match = line.match(/^\s*[-*]\s+(\d{4}-\d{2}-\d{2})\s+(?:计划|任务)\s*[:：]\s*(.+)$/);
      return match ? [entry(match[1], { preview: plainStudyLine(match[2]) }, `#${i + 1}`)] : [];
    }).slice(0, 6);
  }

  if (spec.kind === 'task') {
    const date = documentDate(lines, TASK_ISSUED, lines.length);
    const basis = documentDate(lines, TASK_BASIS, lines.length);
    const items = weeklyTaskItems(lines);
    const metadataOnly = spec.metadataOnly || spec.subject === 'netsec-tutor';
    const explicitNoTask = items.length === 0 && page.eof ? lines.map(line =>
      line.trim().replace(/^[-*+]\s+/, '').replace(/^\*\*([^*]+)\*\*/u, '$1'),
    ).find(line => /^本周无(?:任务|\s*MVE)(?:\s*[:：]\s*\S.*)?$/u.test(line)) : undefined;
    let preview = '';
    let excerpts = [];
    if (!metadataOnly) {
      if (items.length > 0) {
        preview = items[0].label;
        excerpts = items.slice(0, 3).map(item => `${item.checked ? '☑' : '☐'} ${trimStudyLine(item.text, 230)}`);
      } else {
        const note = lines.find(line => /^\s*[-*]\s+(?:\*\*)?本周(?:无(?:任务|\s*MVE)|不排)/u.test(line));
        if (note) {
          const text = plainStudyLine(note.replace(/^\s*[-*]\s+/, ''));
          preview = text.split(/：|:\s/, 1)[0];
          excerpts = [trimStudyLine(text, 230)];
        }
      }
    }
    if (!date && !items.length && !preview && !explicitNoTask) return [];
    return [entry(date, {
      basis, partial: !page.eof, total: items.length, checked: items.filter(item => item.checked).length,
      metadataOnly, items: metadataOnly ? [] : items,
      noTask: Boolean(explicitNoTask),
      noTaskNote: explicitNoTask && !metadataOnly
        ? plainStudyLine(explicitNoTask.replace(/^本周无(?:任务|\s*MVE)\s*[:：]?\s*/u, '')) : '',
      version: !metadataOnly && page.eof && date && basis ? weeklyTaskVersion(page.text) : null,
      preview: trimStudyLine(preview, 84), excerpts,
    })];
  }

  if (spec.kind === 'receipt') {
    const receipts = new Map();
    for (const line of lines) {
      const match = line.match(/^\s*[-*]\s+.+[（(]源\s*[:：]\s*([^\s()（）]+)\s+(\d{4}-\d{2}-\d{2})[）)]\s*$/);
      if (!match) continue;
      const [, from, date] = match;
      if (spec.from && spec.from !== from) continue;
      const key = `${from}/${date}`;
      const previous = receipts.get(key);
      receipts.set(key, entry(date, { from, count: (previous?.count ?? 0) + 1 }, `#${key}`));
    }
    return [...receipts.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
  }

  if (spec.kind === 'feedback') {
    const date = documentDate(lines, ARCHIVE_UPDATED);
    if (!date) return [];
    const excerpts = spec.metadataOnly || spec.subject === 'netsec-tutor' ? [] : feedbackExcerpt(lines).map(line => trimStudyLine(line, 210));
    return [entry(date, { preview: excerpts[0], excerpts })];
  }

  const title = lines.find(line => /^#\s+/.test(line));
  if (!title) return [];
  const date = documentDate(lines, /^\s*更新(?:于)?\s*[:：]\s*(\d{4}-\d{2}-\d{2})\b/);
  const summary = spec.subject ? lines.find(line => /^>\s+\S/.test(line))?.replace(/^>\s+/, '')
    : lines.find(line => /^\|\s*\*\*交接\*\*/.test(line))?.split('|')[2];
  return [entry(date, {
    preview: plainStudyLine(title.replace(/^#\s+/, '')),
    excerpts: summary ? [trimStudyLine(plainStudyLine(summary), 230)] : [],
  })];
}

export function coordinationPreview(entries, selection) {
  const preferred = selection === 'operations' ? ['guideline']
    : selection === 'tutoring' ? ['feedback', 'task', 'guideline']
    : selection === 'english-tutor' ? ['task', 'feedback', 'guideline']
    : ['task', 'feedback', 'receipt', 'notice'];
  const primary = preferred.map(kind => entries.find(entry => entry.kind === kind)).filter(Boolean);
  const filled = new Set([...primary, ...entries]);
  return Array.from(filled).slice(0, 3);
}
