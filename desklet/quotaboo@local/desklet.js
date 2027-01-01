const Clutter = imports.gi.Clutter;
const St = imports.gi.St;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Main = imports.ui.main;
const Mainloop = imports.mainloop;
const Desklet = imports.ui.desklet;
const Settings = imports.ui.settings;

const REFRESH_SECONDS = 60;
const COLORS = { claude: '#e76624', codex: '#338ced', grok: '#00a888', antigravity: '#9b6cf0' };

function short(n) {
    for (let [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']])
        if (n >= size) return (n / size).toFixed(1) + unit;
    return String(n);
}

// St sizes are in physical pixels, so scale them for HiDPI screens.
const px = n => Math.round(n * global.ui_scale);

// In Privacy mode the names that you gave your accounts are left out of every text: "Claude 2" instead of "Claude · Work".
function withoutNames(data) {
    let named = Object.values(data.tools).filter(t => t.name.includes(' · ')).sort((a, b) => b.name.length - a.name.length);
    let quoted = text => JSON.stringify(text).slice(1, -1);
    return named.length ? JSON.parse(named.reduce((all, t) => all.split(quoted(t.name)).join(t.own.replace('-', ' ')), JSON.stringify(data))) : data;
}

// Two folders can share one subscription. Use a visible row for its limits if the original is hidden.
function visibleTools(tools, ids) {
    let names = new Map(ids.filter(id => !tools[id].sameAs).map(id => [(tools[id].ai || id) + ':' + tools[id].name, tools[id].name]));
    return Object.fromEntries(ids.map(id => {
        let tool = tools[id];
        if (!tool.sameAs) return [id, tool];
        let key = (tool.ai || id) + ':' + tool.sameAs;
        let sameAs = names.get(key);
        if (!sameAs) names.set(key, tool.name);
        return [id, { ...tool, sameAs }];
    }));
}

class QuotaBooDesklet extends Desklet.Desklet {
    constructor(metadata, deskletId) {
        super(metadata, deskletId);
        this.setHeader('QuotaBoo');
        this._folder = metadata.path;
        this._script = metadata.path + '/collector.js';
        this._timer = 0;
        this._removed = false;
        this._box = new St.BoxLayout({ vertical: true, style: '' });
        this._scroll = new St.ScrollView({ x_fill: true, y_fill: false });
        this._scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        this._scroll.add_actor(this._box);
        this.setContent(this._scroll);
        this._data = null;
        // Privacy mode hides the folder names at once, not only with the next reading.
        this._config = Gio.File.new_for_path(`${GLib.getenv('QUOTABOO_DATA_DIR') || GLib.get_home_dir() + '/.local/share/quotaboo'}/config.json`);
        this._watch = this._config.monitor_file(Gio.FileMonitorFlags.NONE, null);
        this._watch.connect('changed', () => { if (this._data && !this._removed) this._render(this._data); });
        this.settings = new Settings.DeskletSettings(this, metadata.uuid, deskletId);
        for (let key of ['show-claude', 'show-codex', 'show-grok', 'show-antigravity', 'width', 'font-size', 'opacity', 'show-tokens', 'show-forecast', 'show-offers', 'show-advice', 'show-working', 'show-buddy', 'show-budget'])
            this.settings.bind(key, 'opt_' + key.replace('-', '_'), () => this._applySettings());
        this._applySettings();
        this._loading();
    }

    // Cinnamon paints a red box behind a desklet while its settings are open, which hides the real colours.
    highlight() {}

    on_desklet_added_to_desktop() { this._refresh(true); }

    on_desklet_removed() {
        this._removed = true;
        this._watch.cancel();
        // On a reload this runs after the new copy has started, and must not unregister its settings.
        let registered = Main.settingsManager.uuids[this.settings.uuid] || {};
        if (registered[this.settings.instanceId] === this.settings) this.settings.finalize();
        if (this._timer) Mainloop.source_remove(this._timer);
        this._timer = 0;
    }

    _applySettings() {
        this._box.style = `padding: 14px; spacing: 6px; border-radius: 10px; font-size: ${this.opt_font_size}%; background-color: rgba(25,25,25,${this.opt_opacity / 100}); color: #efefef;`;
        if (this._data) this._render(this._data);
    }

    _private() {
        try {
            let [, bytes] = this._config.load_contents(null);
            return JSON.parse(imports.byteArray.toString(bytes)).privacy === true;
        } catch (e) { return this._data.settings.privacy; }
    }

    _message(text) {
        this._box.destroy_all_children();
        this._box.add_child(new St.Label({ text }));
    }

    // Until the first reading is there. That takes some seconds, because each AI is asked for its limits.
    _loading() {
        this._box.destroy_all_children();
        let row = new St.BoxLayout({ width: px(this.opt_width), style: 'spacing: 12px; padding: 6px 0;' });
        let ghost = new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(`${this._folder}/icon.png`) }), icon_size: 48 });
        // Buddy floats up and down meanwhile.
        ghost.connect('notify::mapped', () => {
            if (ghost.mapped) ghost.ease({ translation_y: -px(6), duration: 800, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1, autoReverse: true });
        });
        row.add(ghost, { y_fill: false, y_align: St.Align.MIDDLE });
        row.add(new St.Label({ text: 'Reading your usage…' }), { expand: true, y_fill: false, y_align: St.Align.MIDDLE });
        this._box.add_child(row);
    }

    // saved: shows the last reading at once, then gets a new one.
    _refresh(saved) {
        try {
            let node = GLib.find_program_in_path('node');
            if (!node) throw new Error('Node.js not found');
            let proc = Gio.Subprocess.new([node, this._script, ...(saved ? ['--saved'] : [])], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            proc.communicate_utf8_async(null, null, (p, res) => {
                if (this._removed) return;
                try {
                    let [, out] = p.communicate_utf8_finish(res);
                    let data = JSON.parse(out);
                    if (data) this._render(this._data = data);
                } catch (e) { this._message('Could not load usage'); global.logError(e); }
                if (saved) this._refresh(); else this._schedule();
            });
        } catch (e) { this._message(e.message); this._schedule(); }
    }

    _schedule() {
        this._timer = Mainloop.timeout_add_seconds(REFRESH_SECONDS, () => { this._timer = 0; this._refresh(); return false; });
    }

    _line(left, right, style) {
        let row = new St.BoxLayout({ width: px(this.opt_width), style: style || '' });
        row.add(new St.Label({ text: left }), { expand: true });
        row.add(new St.Label({ text: right }));
        this._box.add_child(row);
    }

    _buddy(b) {
        let row = new St.BoxLayout({ width: px(this.opt_width), style: 'spacing: 10px;' });
        row.add(new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(b.file) }), icon_size: 44 }), { y_fill: false, y_align: St.Align.MIDDLE });
        let text = new St.Label({ text: b.text, style: 'font-weight: bold;' });
        text.clutter_text.line_wrap = true;
        row.add(text, { expand: true, y_fill: false, y_align: St.Align.MIDDLE });
        this._box.add_child(row);
    }

    // Whether an account is shown. The switches here are for each AI. An account that you added has its own in QuotaBoo.
    _on(id) {
        let t = this._data.tools[id] || {};
        return this['opt_show_' + (t.ai || id)] && this._data.settings?.['show' + t.own] !== false;
    }

    _render(data) {
        if (this._private()) data = withoutNames(data);
        let monitor = Main.layoutManager?.findMonitorForActor(this.actor);
        let workspace = global.workspace_manager?.get_active_workspace() || global.screen?.get_active_workspace();
        let area = monitor && (workspace?.get_work_area_for_monitor(monitor.index) || monitor);
        this._scroll.style = `max-height: ${Math.max(60, Math.floor((area?.height / global.ui_scale || 600) - 64))}px;`;
        let adjustment = this._scroll.vscroll?.adjustment;
        let scrollTop = adjustment?.value || 0;
        this._box.destroy_all_children();
        let ids = Object.keys(data.tools).filter(id => data.tools[id].installed && !data.tools[id].dormant && this._on(id));
        let visible = visibleTools(data.tools, ids);
        if (this.opt_show_buddy) this._buddy(data.buddy[ids.join('+')] || data.buddy.all);
        let told = new Set();
        let group;
        for (let id of ids) {
            let t = visible[id];
            let ai = t.ai || id;
            if (group !== ai && ids.filter(key => (data.tools[key].ai || key) === ai).length > 1) {
                this._line(ai[0].toUpperCase() + ai.slice(1), '', 'font-weight: bold; padding-top: 8px;');
            }
            group = ai;
            let heading = new St.Label({ text: t.name, width: px(this.opt_width), style: 'font-weight: bold; padding-top: 4px;' });
            heading.clutter_text.single_line_mode = false;
            heading.clutter_text.line_wrap = true;
            this._box.add_child(heading);
            if (this.opt_show_tokens) this._line(short(t.today.input + t.today.output) + ' tokens today', '', 'font-size: 90%; padding-top: 4px;');
            if (t.service && !t.service.ok && !told.has(t.ai || id)) {
                told.add(t.ai || id); // once for each AI
                this._line(`${t.name.split(' · ')[0]} is ${t.service.text}`, '', 'color: #fbb315;');
            }
            if (t.sameAs) { this._line(`Same limits as ${t.sameAs}`, '', 'color: #9c9c9c;'); continue; }
            let live = t.limits.filter(l => !l.expired);
            if (!live.length) this._line(t.signedOut && t.ai !== id ? 'Signed out' : 'No current limit data', '', 'color: #9c9c9c;');
            for (let l of live) {
                let p = Math.min(100, l.percent);
                this._line(l.name || l.label, Math.round(l.percent) + '%' + (l.level === 'urgent' ? ' · Critical' : l.level ? ' · Low' : ''), 'color: #cccccc;');
                let track = new St.BoxLayout({ width: px(this.opt_width), height: px(6), style: 'background-color: rgba(255,255,255,0.15); border-radius: 3px;' });
                if (p > 0) track.add_child(new St.Widget({ width: Math.max(3, px(this.opt_width * p / 100)), height: px(6), style: `background-color: ${l.level === 'urgent' ? '#dc3c3d' : l.level ? '#fbb315' : COLORS[t.ai || id]}; border-radius: 3px;` }));
                this._box.add_child(track);
            }
            if (this.opt_show_budget) for (let l of live) if (l.budget) this._line('Today', `${l.budget.used}% of ${l.budget.budget}% budget`, l.budget.over ? 'color: #fbb315;' : 'color: #cccccc;');
            if (this.opt_show_forecast) for (let l of live) if (l.forecast && l.forecast.over) this._line(`${(l.name || l.label).replace(' limit', '')} ${l.percent >= 100 ? 'limit' : 'runs out'}`, l.forecast.short.replace(/^.*run out |^limit /, ''), 'color: #fbb315;');
            if (this.opt_show_offers) for (let x of t.extras) if (!x.none) this._line(x.label, x.value, 'color: #efefef;');
        }
        if (this.opt_show_advice && data.left) for (let [label, items] of data.left.lines.map(l => [l.label, l.items.filter(x => this._on(x.id))]).filter(([, items]) => items.length > 1)) {
            // Three or more don't fit beside the label.
            this._line(label, items.length < 3 ? items.map(x => `${x.name} ${x.value}`).join(' · ') : '', 'color: #cccccc;');
            if (items.length > 2) for (let x of items) this._line('    ' + x.name, x.value, 'color: #cccccc;');
        }
        if (this.opt_show_working && !this._private()) {
            let shown = id => this._on(id);
            let names = ids => ids.filter(shown).map(id => data.tools[id].name).join(', ');
            let working = f => f.working.some(shown);
            let active = data.folders.filter(f => f.activeTools.some(shown)).sort((a, b) => working(b) - working(a)).slice(0, 4);
            let recent = active.length ? null : data.folders.find(f => f.tools.some(shown));
            if (active.length || recent) this._line(active.some(working) ? 'Working now' : active.length ? 'Used recently' : 'Last worked in', '', 'font-weight: bold; padding-top: 4px;');
            for (let f of active) this._line(f.name, working(f) ? `● ${names(f.working)}` : f.agoLabel, 'color: #cccccc;');
            if (recent) this._line(recent.name, recent.lastLabel, 'color: #cccccc;');
        }
        if (scrollTop && adjustment) Mainloop.idle_add(() => {
            if (!this._removed) adjustment.value = scrollTop;
            return false;
        });
    }
}

function main(metadata, deskletId) { return new QuotaBooDesklet(metadata, deskletId); }
