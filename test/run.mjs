// Runs the scripts inside close-when-live.yml against a fake GitHub. No packages needed: node test/run.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const file = new URL('../.github/workflows/close-when-live.yml', import.meta.url);
const yml = readFileSync(file, 'utf8');

// Each `script: |` block: the lines indented deeper than its key.
const scripts = [];
const lines = yml.split('\n');
lines.forEach((line, i) => {
  const m = line.match(/^(\s*)script: \|$/);
  if (!m) return;
  const pad = m[1].length + 2, out = [];
  for (let j = i + 1; j < lines.length && (!lines[j].trim() || lines[j].search(/\S/) >= pad); j++) out.push(lines[j].slice(pad));
  scripts.push(out.join('\n'));
});
const AsyncFunction = (async () => {}).constructor;
const [mark, close] = scripts.map(s => new AsyncFunction('github', 'context', 'core', s));

const REPO = 'org/site';
const type = name => (name ? { name } : null);
const card = (number, over = {}) => ({
  number, state: 'open', type: type('Task'), labels: [], body: '## Done when [AC]\n- [x] AC-1 works\n- [ ] Verified in production\n',
  repository_url: `https://api.github.com/repos/${REPO}`, sub_issues_summary: { total: 0, completed: 0 }, ...over,
});

function world({ cards = [], commits = [], prsBySha = {}, subs = {}, fail = {} } = {}) {
  const w = { cards: new Map(cards.map(c => [c.number, c])), comments: {}, log: [], summary: '', failed: null, calls: [] };
  const err = status => Object.assign(new Error('api'), { status });
  const rest = {
    git: { getCommit: async a => { assert.equal(a.commit_sha, 'merge'); return { data: { parents: [{ sha: 'old-main' }, { sha: 'head' }] } }; } },
    repos: {
      compareCommitsWithBasehead: async a => {
        assert.equal(a.basehead, 'old-main...head');
        w.pages = a.page;
        return { data: { total_commits: commits.length, commits: commits.slice((a.page - 1) * a.per_page, a.page * a.per_page).map(sha => ({ sha })) } };
      },
      listPullRequestsAssociatedWithCommit: async a => ({ data: prsBySha[a.commit_sha] || [] }),
    },
    issues: {
      get: async a => { const c = w.cards.get(a.issue_number); if (!c) throw err(404); return { data: structuredClone(c) }; },
      listComments: async a => ({ data: w.comments[a.issue_number] || [] }),
      addLabels: async a => {
        w.calls.push(['label', a.issue_number]);
        const c = w.cards.get(a.issue_number);
        for (const name of a.labels) if (!c.labels.some(l => l.name === name)) c.labels.push({ name });
      },
      createComment: async a => {
        if (fail.comment) { fail.comment = false; throw err(502); }
        w.calls.push(['comment', a.issue_number]);
        (w.comments[a.issue_number] ||= []).push({ body: a.body, user: { type: 'Bot' } });
      },
      update: async a => {
        const c = w.cards.get(a.issue_number);
        if ('body' in a) { assert.deepEqual(Object.keys(a).sort(), ['body', 'issue_number', 'owner', 'repo']); w.calls.push(['body', a.issue_number]); c.body = a.body; return; }
        w.calls.push(['update', a.issue_number, a.state, a.state_reason]);
        c.state = a.state;
      },
    },
  };
  w.github = {
    rest,
    paginate: async (fn, a) => {
      if (typeof fn === 'function') return (await fn(a)).data;
      assert.match(fn, /sub_issues$/);
      return subs[a.issue_number] || [];
    },
  };
  const summary = {
    addHeading: t => { w.summary += `${t}\n`; return summary; },
    addRaw: t => { w.summary += t; return summary; },
    addList: a => { w.summary += a.map(x => `* ${x}\n`).join(''); return summary; },
    write: async () => { w.wrote = true; },
  };
  w.core = { info: t => w.log.push(t), warning: t => w.log.push(t), setFailed: t => { w.failed = t; }, summary };
  const ctx = payload => ({ repo: { owner: 'org', repo: 'site' }, payload });
  w.release = pr => mark(w.github, ctx({ pull_request: { merged: true, base: { ref: 'main' }, body: '', merge_commit_sha: 'merge', ...pr, head: { ref: 'staging', sha: 'head', ...pr.head } } }), w.core);
  // An edit: by default the last tick on the card is the one that was just made.
  w.edit = (n, from) => {
    const body = w.cards.get(n).body;
    const at = body.search(/\[x\](?![\s\S]*\[x\])/i);
    return close(w.github, ctx({ issue: { number: n, body }, changes: { body: { from: from ?? `${body.slice(0, at + 1)} ${body.slice(at + 2)}` } } }), w.core);
  };
  w.said = n => (w.comments[n] || []).map(c => c.body);
  w.has = n => w.cards.get(n).labels.some(l => l.name === 'released');
  return w;
}
const shipped = (number, body, sha) => ({ number, body, merged_at: 'x', merge_commit_sha: sha });
const RELEASED = [{ name: 'released' }];
const DONE = '## Done when [AC]\n- [x] AC-1 works\n- [x] Verified in production\n';

const tests = {
  'release with two PRs: tasks marked, epic untouched, nothing closed': async () => {
    const w = world({
      cards: [card(12), card(13, { type: type('Bug') }), card(5, { type: type('Epic') })], commits: ['a', 'b'],
      prsBySha: { a: [shipped(101, 'Part of #12\nPart of #5', 'a')], b: [shipped(102, '- Part of #13\n- Part of org/site#5', 'b')] },
    });
    await w.release({ number: 200 });
    assert.deepEqual(w.calls, [['label', 12], ['comment', 12], ['label', 13], ['comment', 13]]);
    assert.match(w.said(12)[0], /Merged to main in release #200\.[\s\S]*Once the deploy finishes, check it live/);
    assert.match(w.summary, /#5: type Epic/);
    assert.equal(w.failed, null);
  },
  'hotfix PR straight to main uses its own body': async () => {
    const w = world({ cards: [card(12)], commits: ['h'], prsBySha: { h: [shipped(300, 'Part of #12', 'merge')] } });
    await w.release({ number: 300, head: { ref: 'hotfix/12-x' }, body: 'Part of #12' });
    assert.match(w.said(12)[0], /hotfix #300/);
    assert.equal(w.said(12).length, 1);
  },
  're-run posts no second comment; a later release posts its own': async () => {
    const w = world({ cards: [card(12)] });
    await w.release({ number: 20, body: 'Part of #12' });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.equal(w.said(12).length, 1);
    await w.release({ number: 2, body: 'Part of #12' });
    assert.equal(w.said(12).length, 2);
  },
  'marker pasted by a person does not hide the comment': async () => {
    const w = world({ cards: [card(12)] });
    w.comments[12] = [{ body: '<!-- close-when-live #20 -->', user: { type: 'User' } }];
    await w.release({ number: 20, body: 'Part of #12' });
    assert.equal(w.said(12).length, 2);
  },
  'failed comment turns the run red; a re-run finishes it': async () => {
    const w = world({ cards: [card(12)], fail: { comment: true } });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.match(w.failed, /#12: not finished/);
    await w.release({ number: 20, body: 'Part of #12' });
    assert.equal(w.said(12).length, 1);
  },
  'card with no [AC] is told to add one': async () => {
    const w = world({ cards: [card(12, { body: '## Notes\n- [ ] not a check' })] });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.match(w.said(12)[0], /no done-when list/);
    assert.match(w.said(12)[0], /`not a check`/);
  },
  'card whose last box is something else is told to add it, and open boxes are listed': async () => {
    const w = world({ cards: [card(12, { body: '### [AC] checks\n- [ ] AC-1 one\n- [x] AC-2 two' })] });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.match(w.said(12)[0], /Add `- \[ \] Verified in production` as the last line of this card's done-when list/);
    assert.match(w.said(12)[0], /- `AC-1 one`/);
    assert.doesNotMatch(w.said(12)[0], /AC-2 two/);
  },
  'a box ticked before the merge is unticked, nothing else changes, and a re-run leaves a later tick alone': async () => {
    const body = '\r\n# Card \u{1F600}\r\n- [x] Verified in production later\r\n> ## Done when\r\n> - [x] one  \r\n> * [X] AC-2: Verified in production.\t\r\ntail\n\n';
    const w = world({ cards: [card(12, { body })] });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.equal(w.cards.get(12).body, body.replace('[X] AC-2', '[ ] AC-2'));
    assert.deepEqual(w.calls.map(c => c[0]), ['body', 'label', 'comment']);
    assert.match(w.said(12)[0], /unticked again/);
    assert.equal(w.cards.get(12).state, 'open');
    w.cards.get(12).body = body;
    await w.release({ number: 20, body: 'Part of #12' });
    assert.equal(w.cards.get(12).body, body);
  },
  'a done-when list of plain bullets is not told to start a new section': async () => {
    const w = world({ cards: [card(12, { body: '**Done when** (scope):\n- it works' })] });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.match(w.said(12)[0], /^Add `- \[ \] Verified/m);
    assert.doesNotMatch(w.said(12)[0], /heading/);
  },
  'a live box that is not last is unticked and asked to move': async () => {
    const w = world({ cards: [card(12, { body: '## [AC]\n- [x] Verified in production\n- [x] two' })] });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.match(w.said(12)[0], /^Move /m);
    assert.match(w.cards.get(12).body, /\[ \] Verified/);
  },
  'parent card is not labelled, only listed': async () => {
    const w = world({ cards: [card(12, { type: type('Feature'), sub_issues_summary: { total: 2, completed: 2 } })] });
    await w.release({ number: 20, body: 'Part of #12' });
    assert.deepEqual(w.calls, []);
    assert.match(w.summary, /Parent cards, to close by hand:\n\* #12/);
  },
  '"Part of" forms: lists, bold, URLs': async () => {
    const w = world({ cards: [80, 175, 3, 4, 5, 6].map(n => card(n)) });
    await w.release({ number: 20, body: [
      'Part of #80, #175', '**Part of** #3 and #4', '- **Part of #5**', 'Part of: https://github.com/Org/Site/issues/6#issuecomment-1',
      'Part of https://github.com/org/other/issues/7, org/third#8', '<!-- Part of #9 -->', 'This is part of #10', 'Part of #80 which replaced #11',
    ].join('\n') });
    assert.ok([80, 175, 3, 4, 5, 6].every(w.has));
    assert.match(w.summary, /\* org\/other#7\n\* org\/third#8\n/);
    assert.doesNotMatch(w.summary, /#(9|10|11)\b/);
  },
  'types Goal, Tracker and none are left alone; none is in the summary': async () => {
    const w = world({ cards: [card(1, { type: type('Goal') }), card(2, { type: null }), card(3, { type: type('Tracker') })] });
    await w.release({ number: 20, body: 'Part of #1\nPart of #2\nPart of #3' });
    assert.deepEqual(w.calls, []);
    assert.match(w.summary, /#2: no issue type/);
  },
  'closed card, a PR number and a missing card are skipped without failing': async () => {
    const w = world({ cards: [card(1, { state: 'closed' }), card(2, { pull_request: {} })] });
    await w.release({ number: 20, body: 'Part of #1\nPart of #2\nPart of #99' });
    assert.deepEqual(w.calls, []);
    assert.equal(w.failed, null);
    assert.match(w.summary, /#99: not found/);
  },
  'cross-repo line is listed, not touched': async () => {
    const w = world({ cards: [card(7)] });
    await w.release({ number: 20, body: 'Part of org/other#7' });
    assert.deepEqual(w.calls, []);
    assert.match(w.summary, /close by hand:\n\* org\/other#7/);
  },
  'a PR whose merge is not in this release is ignored': async () => {
    const w = world({ cards: [card(12)], commits: ['a'], prsBySha: { a: [shipped(101, 'Part of #12', 'zzz'), { number: 102, body: 'Part of #12', merged_at: null, merge_commit_sha: 'a' }] } });
    await w.release({ number: 20 });
    assert.deepEqual(w.calls, []);
  },
  'a release of 260 commits is read page by page and stays green': async () => {
    const commits = Array.from({ length: 260 }, (_, i) => `s${i}`);
    const w = world({ cards: [card(12)], commits, prsBySha: { s255: [shipped(101, 'Part of #12', 's255')] } });
    await w.release({ number: 20 });
    assert.equal(w.pages, 3);
    assert.ok(w.has(12));
    assert.equal(w.failed, null);
  },
  'a release over the limit turns the run red': async () => {
    const w = world({ commits: Array.from({ length: 900 }, (_, i) => `s${i}`) });
    await w.release({ number: 20 });
    assert.match(w.failed, /Read 800 of 900 commits/);
  },
  'unmerged closed PR does nothing': async () => {
    const w = world({ cards: [card(12)] });
    await w.release({ number: 20, merged: false, body: 'Part of #12' });
    assert.deepEqual(w.calls, []);
    assert.ok(!w.wrote);
  },
  'CRLF line endings in PR and card': async () => {
    const w = world({ cards: [card(12, { body: DONE.replace(/\n/g, '\r\n') }), card(13)] });
    await w.release({ number: 20, body: 'Hi\r\nPart of #12\r\n- Part of #13\r\n' });
    assert.ok(w.has(12) && w.has(13));
    w.cards.get(12).body = DONE.replace(/\n/g, '\r\n');
    await w.edit(12);
    assert.equal(w.cards.get(12).state, 'closed');
  },
  'malicious card text is quoted, never run or rendered': async () => {
    const evil = "`); globalThis.pwned = 1; (` @everyone <!-- x --> ${globalThis.pwned = 1} </details>";
    const w = world({ cards: [card(12, { title: evil, body: `## [AC]\n- [ ] ${evil}\n- [ ] Verified in production` })] });
    await w.release({ number: 20, title: evil, head: { ref: 'hotfix/$(id)' }, body: `${evil}\nPart of #12` });
    const line = w.said(12)[0].split('\n').find(l => l.includes('@everyone'));
    assert.match(line, /^- `[^`]*`$/);
    assert.equal(globalThis.pwned, undefined);
    assert.doesNotMatch(w.summary + w.log.join(), /everyone/);
  },
  'edit: all ticked closes as completed with one comment': async () => {
    const w = world({ cards: [card(12, { labels: RELEASED, body: DONE })] });
    await w.edit(12);
    assert.deepEqual(w.calls, [['update', 12, 'closed', 'completed'], ['comment', 12]]);
    await w.edit(12);
    assert.equal(w.calls.length, 2);
  },
  'reopened card: other edits leave it open; untick and tick closes it': async () => {
    const w = world({ cards: [card(12, { labels: RELEASED, body: `${DONE}\nmore` })] });
    await w.edit(12, DONE);
    assert.deepEqual(w.calls, []);
    assert.match(w.log.join(), /already complete before this edit/);
    await w.edit(12);
    assert.equal(w.cards.get(12).state, 'closed');
  },
};

const staysOpen = {
  'last box unticked': [{}],
  'an earlier box unticked': [{ body: '## [AC]\n- [ ] one\n- [x] Verified in production' }],
  'an unticked box under a sub-heading of [AC]': [{ body: '## [AC]\n### Phone\n- [ ] one\n### All\n- [x] Verified in production' }],
  'an unticked box in a second [AC] section': [{ body: '## [AC] a\n- [ ] one\n## Notes\n## [AC] b\n- [x] Verified in production' }],
  'bold Done when with an open box, and a new [AC] section added': [{ body: '**Done when**\n- [ ] one\n\n## [AC]\n- [x] Verified in production' }],
  'an unticked box outside any list': [{ body: `- [ ] stray\n\n${DONE}` }],
  'an unticked quoted box': [{ body: '## [AC]\n> - [ ] one\n\n- [x] Verified in production' }],
  'an unticked box after a one-line ```x```': [{ body: '## [AC]\n```x```\n- [ ] one\n```x```\n- [x] Verified in production' }],
  'an unticked box after a fence that never closes': [{ body: '## [AC]\n- a\n  ```\n- [ ] one\n- [x] Verified in production' }],
  'an unticked box between fences of two list items': [{ body: '## [AC]\n- a\n  ```\n- [ ] one\n- b\n  ```\n- [x] Verified in production' }],
  'last box says "Not verified in production yet"': [{ body: '## [AC]\n- [x] Not verified in production yet' }],
  'last box says more than the exact words': [{ body: '## [AC]\n- [x] Verified in production on Monday' }],
  'no released label': [{ body: DONE, labels: [] }],
  'open sub-issue': [{ body: DONE }, { 12: [{ state: 'open' }] }],
  'sub-issue this token cannot see': [{ body: DONE, sub_issues_summary: { total: 1, completed: 0 } }],
  'last box is not "Verified in production"': [{ body: '## [AC]\n- [x] Verified in production\n- [x] AC-2' }],
  'the box is only inside a code fence': [{ body: '## [AC]\n```\n- [x] Verified in production\n```' }],
  'no [AC] section': [{ body: '- [x] Verified in production' }],
  'type Epic': [{ body: DONE, type: type('Epic') }],
  'no type': [{ body: DONE, type: null }],
};
for (const [name, [over, subs]] of Object.entries(staysOpen)) tests[`edit: ${name} does nothing`] = async () => {
  const w = world({ cards: [card(12, { labels: RELEASED, ...over })], subs });
  await w.edit(12);
  assert.deepEqual(w.calls, []);
  assert.match(w.log.join(), /stays open/);
};
tests['edit: closed sub-issues do not block'] = async () => {
  const w = world({ cards: [card(12, { labels: RELEASED, body: DONE, sub_issues_summary: { total: 1, completed: 0 } })], subs: { 12: [{ state: 'closed' }] } });
  await w.edit(12);
  assert.equal(w.cards.get(12).state, 'closed');
};

for (const [name, body] of Object.entries({
  'heading Done when': '### Done when\n- [x] AC-1: Verified in production.',
  'bold **Done when**': '**Done when**\n- [x] one\n- [x] verified in production\n\n**Notes:** none',
  'bold **Done when:**': '**Done when:**\n1. [x] AC-4 Verified in production',
  'quoted list, and an unticked box inside a closed fence': '> ## [AC]\n> - [x] Verified in production\n\n```md\n- [ ] sample\n```',
})) tests[`edit: ${name} closes`] = async () => {
  const w = world({ cards: [card(12, { labels: RELEASED, body })] });
  await w.edit(12);
  assert.equal(w.cards.get(12).state, 'closed');
};

// Checks on the file itself.
tests['two scripts, no expressions inside them, same shared code'] = async () => {
  assert.equal(scripts.length, 2);
  for (const s of scripts) assert.ok(!s.includes('${{'));
  const shared = scripts.map(s => s.split('--- shared')[1].split('--- end shared')[0]);
  assert.equal(shared[0], shared[1]);
};
// The conditions are valid JavaScript once contains() is replaced.
const conditions = text => [...text.matchAll(/^    if: (?:>-\n((?:      .*\n)+)|(.*)\n)/gm)].map(m => {
  const js = (m[1] || m[2]).replace(/contains\(github\.event\.issue\.labels\.\*\.name, 'released'\)/g, "github.event.issue.labels.some(l => l.name === 'released')");
  return github => !!new Function('github', `return (${js.trim()})`)(github);
});
const merged = (m, ref = 'main') => ({ event_name: 'pull_request', event: { action: 'closed', pull_request: { merged: m, base: { ref } } } });
const edited = (labels, changes = { body: { from: '' } }, state = 'open') => ({ event_name: 'issues', event: { action: 'edited', changes, issue: { state, labels } } });
tests['job conditions start a runner only when needed'] = async () => {
  const [m, c] = conditions(yml);
  assert.deepEqual([merged(true), merged(false), merged(true, 'staging'), edited(RELEASED)].map(m), [true, false, false, false]);
  assert.deepEqual([edited(RELEASED), edited([]), edited(RELEASED, { title: { from: '' } }), edited(RELEASED, undefined, 'closed'), merged(true)].map(c), [true, false, false, false, false]);
};
tests['caller example condition'] = async () => {
  const [c] = conditions(readFileSync(new URL('../docs/caller-example.yml', import.meta.url), 'utf8'));
  assert.deepEqual([merged(true), merged(false), edited(RELEASED), edited([])].map(c), [true, false, true, false]);
};

let bad = 0;
for (const [name, run] of Object.entries(tests)) {
  try { await run(); console.log(`ok   ${name}`); } catch (e) { bad++; console.log(`FAIL ${name}\n     ${e.message}`); }
}
console.log(`\n${Object.keys(tests).length - bad} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
