'use strict';
// Runs the desktop widget and the panel icon with small stand-ins for Cinnamon, and looks at the words they show.
const { SOURCE, root, put, lines, collectIn } = require('./helpers.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

class Widget {
  constructor(props = {}) { Object.assign(this, { kids: [], clutter_text: {} }, props); }
  add_child(kid) { this.kids.push(kid); }
  destroy_all_children() { this.kids = []; }
  get_n_children() { return this.kids.length; }
  connect(signal, fn) { if (signal === 'clicked') this.click = fn; }
  has_key_focus() { return false; }
  set_policy() {}
}
for (const name of ['add', 'add_actor', 'set_child', 'addActor']) Widget.prototype[name] = Widget.prototype.add_child;
const words = w => [w.text, w.label, ...w.kids.flatMap(words)].filter(Boolean);
const find = (w, label) => (w.label === label || words(w).includes(label) && w.click ? w : w.kids.map(k => find(k, label)).find(Boolean));

// Starts one of the two with `data` as the answer of the collector.
function start(folder, data) {
  const dir = path.join(SOURCE, folder);
  const schema = JSON.parse(fs.readFileSync(path.join(dir, 'settings-schema.json'), 'utf8'));
  const seen = { cancelled: false };
  class Settings {
    constructor(target) { this.target = target; }
    bind(key, prop) { this.target[prop] = schema[key].default; }
    finalize() {}
  }
  class Base {
    constructor(...a) { this.actor = new Widget(); this._init(...a); }
    _init() {}
    setHeader() {} setContent(box) { seen.box = box; }
    hide_applet_icon() {} hide_applet_label() {} set_applet_tooltip() {}
  }
  class Menu {
    constructor() { this.actor = { grab_key_focus() {} }; }
    addActor(box) { seen.box = box; }
    connect(signal, fn) { this.open = () => fn(this, true); }
    addMenu() {} close() {}
  }
  const file = p => ({ load_contents: () => [true, fs.readFileSync(p)], monitor_file: () => ({ connect: (signal, fn) => { seen.changed = fn; }, cancel() { seen.cancelled = true; } }) });
  const imports = {
    gi: {
      Clutter: { AnimationMode: {} }, Pango: { EllipsizeMode: {} },
      St: { Align: {}, PolicyType: {}, BoxLayout: Widget, Widget, Label: Widget, Icon: Widget, Button: Widget, ScrollView: Widget },
      GLib: { getenv: k => process.env[k], get_home_dir: () => root, find_program_in_path: () => 'node', file_get_contents: f => [true, fs.readFileSync(f)] },
      Gio: { File: { new_for_path: file }, FileIcon: class {}, FileMonitorFlags: {}, SubprocessFlags: {},
        Subprocess: { new: () => ({ communicate_utf8_async: (a, b, done) => done({ communicate_utf8_finish: () => [true, JSON.stringify(data), ''] }) }) } },
    },
    ui: { applet: { TextIconApplet: Base, AppletPopupMenu: Menu }, popupMenu: { PopupMenuManager: Menu }, desklet: { Desklet: Base }, main: { settingsManager: { uuids: {} } }, settings: { AppletSettings: Settings, DeskletSettings: Settings } },
    mainloop: { timeout_add_seconds: () => 1, source_remove() {}, idle_add: fn => fn() },
    byteArray: { toString: b => b.toString() },
  };
  const code = fs.readFileSync(path.join(dir, folder.startsWith('applet') ? 'applet.js' : 'desklet.js'), 'utf8');
  const main = new Function('imports', 'global', `${code}\nreturn main;`)(imports, { ui_scale: 1, logError: e => { throw e; } });
  return { it: main({ path: dir, uuid: 'x' }, 0, 24, 1), seen, text: () => words(seen.box) };
}

const config = path.join(process.env.QUOTABOO_DATA_DIR, 'config.json');
const setPrivacy = privacy => put(config, JSON.stringify({ privacy }));
function reading() {
  setPrivacy(false);
  const at = new Date().toISOString();
  put(`${root}/codex/sessions/r.jsonl`, lines([{ timestamp: at, type: 'session_meta', payload: { id: 'r', cwd: '/srv/plantedname' } },
    { timestamp: at, type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { total_tokens: 1 }, last_token_usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 1 } } } }]));
  return collectIn(root);
}

test('widget: Privacy mode hides folder names at once, without a new reading', () => {
  const { it, seen, text } = start('desklet/quotaboo@local', reading());
  it.on_desklet_added_to_desktop();
  assert.ok(text().includes('plantedname'), text().join(', '));
  setPrivacy(true);
  seen.changed();
  assert.ok(!text().includes('plantedname') && text().includes('Codex'), text().join(', '));
  fs.rmSync(config); // unreadable: what the last reading said counts
  seen.changed();
  assert.ok(text().includes('plantedname'));
  it.on_desklet_removed();
  assert.ok(seen.cancelled);
});

test('panel icon: Privacy mode hides folder and chat names as soon as the popup opens', () => {
  const data = reading();
  const chat = (tool, name) => ({ id: name, tool, name, pid: 5, folder: 'plantedname', context: 90000, lastLabel: 'now' });
  data.sessions = [chat('claude', 'Chat A'), chat('codex', 'Chat B')];
  const { it, seen, text } = start('applet/quotaboo-panel@local', data);
  it.menu.open();
  assert.ok(text().includes('plantedname'), text().join(', '));
  // Only an AI whose terminal takes the command is offered to compact.
  for (const [name, compact] of [['Chat A', true], ['Chat B', false]]) {
    it.menu.open();
    find(seen.box, 'Continue a chat').click();
    find(seen.box, name).click();
    assert.strictEqual(text().includes('Compact this chat'), compact, name);
  }
  setPrivacy(true);
  it.menu.open();
  assert.ok(!text().some(t => /plantedname|Continue/.test(t)) && text().includes('Codex'), text().join(', '));
  // A reading that comes in while a chat is being chosen closes that list too.
  it._step = { chat: data.sessions[0] };
  it._render(data);
  assert.ok(!text().some(t => /plantedname|Chat A/.test(t)), text().join(', '));
});
