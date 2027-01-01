const Applet = imports.ui.applet;
const Clutter = imports.gi.Clutter;
const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const Main = imports.ui.main;
const Pango = imports.gi.Pango;
const St = imports.gi.St;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;

const REFRESH_SECONDS = 60;
let WIDTH = 300; // 220 when compact
const COLORS = { claude: '#e76624', codex: '#338ced', grok: '#00a888', antigravity: '#9b6cf0' };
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

class QuotaBooApplet extends Applet.TextIconApplet {
    // Cinnamon's own applet classes set themselves up in _init, not in the constructor.
    _init(metadata, orientation, panelHeight, instanceId) {
        super._init(orientation, panelHeight, instanceId);
        this._path = metadata.path;
        this._step = null; // where "Continue a chat" is, or null for the normal popup
        this._timer = 0;
        this._removed = false;
        this.hide_applet_icon(); // the coloured dots take its place
        this.hide_applet_label(true);
        this._items = new St.BoxLayout({ style: 'spacing: 14px;' });
        this.actor.add(this._items, { y_fill: false, y_align: St.Align.MIDDLE });
        this._items.add(this._ghost(18), { y_fill: false, y_align: St.Align.MIDDLE });
        this.set_applet_tooltip('QuotaBoo');
        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);
        this._box = new St.BoxLayout({ vertical: true, style: 'padding: 14px 18px; spacing: 12px;' });
        this.menu.addActor(this._box);
        this.menu.connect('open-state-changed', (menu, open) => { if (open && this._data) { this._step = null; this._homeScroll = null; this._renderHome(this._data); } });
        this._data = null;
        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        for (let key of ['show-claude', 'show-codex', 'show-grok', 'show-antigravity', 'limits'])
            this.settings.bind(key, 'opt_' + key.replace('-', '_'), () => { if (this._data) this._render(this._data); });
        this._loading();
        this._refresh(['--saved']); // the last reading at once, then a new one
    }

    // Buddy floats up and down until the first reading is there.
    _ghost(size) {
        let ghost = new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(`${this._path}/icon.png`) }), icon_size: size });
        ghost.connect('notify::mapped', () => {
            if (ghost.mapped) ghost.ease({ translation_y: -px(size / 8), duration: 800, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE, repeatCount: -1, autoReverse: true });
        });
        return ghost;
    }

    _loading() {
        let row = new St.BoxLayout({ width: px(WIDTH), style: 'spacing: 12px;' });
        row.add(this._ghost(48), { y_fill: false, y_align: St.Align.MIDDLE });
        row.add(new St.Label({ text: 'Reading your usage…' }), { expand: true, y_fill: false, y_align: St.Align.MIDDLE });
        this._box.add_child(row);
    }

    _showText(text, color) {
        let item = new St.BoxLayout({ style: 'spacing: 6px;' });
        if (color) item.add(new St.Widget({ width: px(9), height: px(9), style: `background-color: ${color}; border-radius: 5px;` }), { y_fill: false, y_align: St.Align.MIDDLE });
        item.add(new St.Label({ text, style_class: 'applet-label' }), { y_fill: false, y_align: St.Align.MIDDLE });
        this._items.add_child(item);
    }

    on_applet_clicked() { this.menu.toggle(); }

    on_applet_removed_from_panel() {
        this._removed = true;
        this.settings.finalize();
        if (this._timer) Mainloop.source_remove(this._timer);
        this._timer = 0;
    }

    _refresh(args) {
        if (this._timer) Mainloop.source_remove(this._timer);
        this._timer = 0;
        try {
            this._run('collector.js', args, out => {
                try {
                    let data = JSON.parse(out);
                    if (data) this._render(this._data = data);
                } catch (e) { this._items.destroy_all_children(); this._showText('AI ?'); global.logError(e); }
                if (args[0] === '--saved') this._refresh([]); else this._schedule();
            });
        } catch (e) { this._items.destroy_all_children(); this._showText('AI ?'); this.set_applet_tooltip(e.message); this._schedule(); }
    }

    // Runs one of the scripts in this folder, then calls done(output, error).
    _run(script, args, done) {
        let node = GLib.find_program_in_path('node');
        if (!node) throw new Error('Node.js not found');
        let proc = Gio.Subprocess.new([node, `${this._path}/${script}`, ...args], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        proc.communicate_utf8_async(null, null, (p, res) => {
            if (this._removed) return;
            let out = '', err = '';
            try { [, out, err] = p.communicate_utf8_finish(res); } catch (e) { err = e.message; }
            done(out, err);
        });
    }

    _schedule() {
        if (this._timer) Mainloop.source_remove(this._timer);
        this._timer = Mainloop.timeout_add_seconds(REFRESH_SECONDS, () => { this._timer = 0; this._refresh([]); return false; });
    }

    _row(parent, left, right) {
        let row = new St.BoxLayout({ width: px(WIDTH) });
        row.add(left, { expand: true, x_fill: false, x_align: St.Align.START, y_fill: false, y_align: St.Align.MIDDLE });
        if (right) row.add(right, { y_fill: false, y_align: St.Align.MIDDLE });
        parent.add_child(row);
        return row;
    }

    _label(text, style, faded) {
        let label = new St.Label({ text, ...(style ? { style } : {}) });
        if (faded) label.opacity = 165; // keeps the theme's own text colour
        return label;
    }

    _line(parent) {
        parent.add_child(new St.Widget({ width: px(WIDTH), height: px(1), style: 'background-color: rgba(128,128,128,0.35);' }));
    }

    _button(text, onClick, padding = 'padding: 5px 12px;', faint = 0.22) {
        let button = new St.Button({ reactive: true, can_focus: true, track_hover: true });
        if (text) button.label = text;
        let paint = () => { button.style = `${padding} border-radius: 6px; background-color: rgba(128,128,128,${button.hover || button.has_key_focus() ? 0.45 : faint});`; };
        button.connect('notify::hover', paint);
        button.connect('key-focus-in', paint);
        button.connect('key-focus-out', paint);
        button.connect('clicked', () => onClick(button));
        paint();
        return button;
    }

    _limit(parent, id, l, compact) {
        let p = Math.min(100, l.percent);
        let color = l.level === 'urgent' ? '#dc3c3d' : l.level ? '#fbb315' : COLORS[id];
        let group = new St.BoxLayout({ vertical: true, style: 'spacing: 4px;' });
        parent.add_child(group);
        let value = new St.BoxLayout({ style: 'spacing: 8px;' });
        if (compact && !l.idle && l.resetShort) value.add(this._label(l.resetShort, 'font-size: 90%;', true), { y_fill: false, y_align: St.Align.MIDDLE });
        value.add_child(this._label((l.level === 'urgent' ? 'Critical · ' : l.level ? 'Low · ' : '') + Math.round(l.percent) + '%', 'font-weight: bold;'));
        this._row(group, this._label(compact && l.short === '5h' ? '5h' : l.name || l.label), value);
        let track = new St.BoxLayout({ width: px(WIDTH), height: px(7), style: 'background-color: rgba(128,128,128,0.3); border-radius: 4px;' });
        if (p > 0) track.add_child(new St.Widget({ width: Math.max(px(7), px(WIDTH * p / 100)), height: px(7), style: `background-color: ${color}; border-radius: 4px;` }));
        group.add_child(track);
        if (!compact) this._row(group, this._label(l.idle ? 'Not started' : 'Resets ' + l.resetLabel, 'font-size: 90%;', true));
        if (l.budget && (l.budget.over || !compact)) this._row(group, this._label((l.budget.over ? 'Over budget · ' : '') + l.budget.text, 'font-size: 90%;' + (l.budget.over ? ' color: #fbb315;' : ''), !l.budget.over));
        if (l.forecast && l.forecast.over) this._row(group, this._label((compact ? l.forecast.short[0].toUpperCase() + l.forecast.short.slice(1) : l.forecast.text), 'font-size: 90%; color: #fbb315;'));
    }

    _render(data) {
        let { privacy } = this._config();
        if (privacy) data = withoutNames(data);
        let parts = [];
        let shown = Object.keys(data.tools).filter(id => this._shown(id));
        let visible = visibleTools(data.tools, shown);
        let ids = shown.filter(id => !visible[id].sameAs);
        let providers = [...new Set(ids.map(id => data.tools[id].ai || id))];
        for (let ai of providers) {
            let group = ids.filter(id => (data.tools[id].ai || id) === ai);
            let preferred = data.settings?.accountDefaults?.find(id => group.includes(id)) || ai;
            let active = group.filter(id => data.tools[id].limits.some(l => l.short && !l.expired));
            let id = active.includes(preferred) ? preferred : active[0];
            if (!id) continue;
            let t = data.tools[id];
            let live = t.limits.filter(l => !l.expired);
            // An AI without the chosen limit, like Grok without a 5-hour one, shows the limit it does have.
            let all = this.opt_limits === 'both' || !t.limits.some(l => l.short === this.opt_limits);
            let main = live.filter(l => l.short && (all || this.opt_limits === l.short));
            // A panel has no room for two limits of many accounts, so then it is the one with the least left.
            if (ids.length > 4) main = main.sort((a, b) => b.percent - a.percent).slice(0, 1);
            const name = t.name.length > 23 ? ai[0].toUpperCase() + ai.slice(1) : t.name;
            if (main.length) parts.push([`${group.some(id => data.tools[id].limits.some(l => !l.expired && l.level)) ? 'Low · ' : ''}${name} ${main.map(l => `${l.short} ${Math.round(l.percent)}%`).join(' · ')}${group.length > 1 ? ` (+${group.length - 1})` : ''}`, COLORS[t.ai || id]]);
        }
        this._items.destroy_all_children();
        for (let [text, color] of parts) this._showText(text, color);
        if (!parts.length) this._showText('AI');
        let names = new Map(ids.flatMap(id => data.tools[id].limits).filter(l => l.short && l.name).map(l => [l.short, l.name.toLowerCase()]));
        this.set_applet_tooltip(`${names.size ? `${[...names].map(([short, name]) => `${short} = ${name}`).join(', ')}. ` : ''}Updated ${data.updatedLabel}`);
        if (privacy) this._step = null;
        if (!this._step) this._renderHome(data); // a refresh must not interrupt a choice
    }

    // Whether an account is shown. The switches here are for each AI. An account that you added has its own in QuotaBoo.
    _on(id) {
        let t = this._data.tools[id] || {};
        return this['opt_show_' + (t.ai || id)] && this._data.settings?.['show' + t.own] !== false;
    }

    _shown(id) { let t = this._data.tools[id]; return t.installed && !t.dormant && this._on(id); }

    // One choice in a list: a name with a fainter line below it.
    _choice(parent, title, detail, onClick) {
        let text = new St.BoxLayout({ vertical: true, width: px(WIDTH - 20) });
        for (let [t, style, faded] of [[title, 'font-weight: bold;'], [detail, 'font-size: 90%;', true]]) {
            if (!t) continue;
            let label = this._label(t, style, faded);
            label.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            text.add_child(label);
        }
        let button = this._button(null, onClick, 'padding: 6px 10px;', 0.12);
        button.set_child(text);
        parent.add_child(button);
    }

    // "Continue a chat": pick a chat, a tool and a model, then a new chat opens in a terminal.
    _go(step) {
        this._step = step;
        // Wait until the click has been handled before its button is removed.
        Mainloop.idle_add(() => { if (!this._removed && this._step === step) this._renderStep(step); return false; });
    }

    _renderStep(step) {
        let data = this._data;
        this._homeScroll = null;
        if (this.menu.isOpen) this.menu.actor.grab_key_focus(); // or the popup would close with the button that had the focus
        this._box.destroy_all_children();
        let say = (text, style, faded) => {
            let label = this._label(text, style, faded);
            label.width = px(WIDTH);
            label.clutter_text.line_wrap = true;
            this._box.add_child(label);
        };
        let list = new St.BoxLayout({ vertical: true, style: 'spacing: 6px;' });
        let count = 0;
        let add = (...args) => { count++; this._choice(list, ...args); };
        let back = null;
        if (step.error) {
            say(step.error, 'color: #fbb315;');
            back = step.back;
        } else if (step.wait) {
            say(step.wait, '', true);
        } else if (step.done) {
            say(step.done);
        } else if (!step.chat) {
            say('Select a chat to continue', 'font-weight: bold;');
            for (let s of data.sessions.filter(s => this._on(s.tool))) {
                let size = s.context ? `, ${Math.round(s.context / 1000)}K` : '';
                add((s.long ? 'Long chat · ' : '') + s.name, `${data.tools[s.tool].name} in ${s.folder}${size}, ${s.busy ? 'working now' : s.lastLabel}`, () => this._go({ chat: s }));
            }
            if (!count) say('No open chats found.', '', true);
        } else if (!step.to) {
            say(`Continue "${step.chat.name}" in`, 'font-weight: bold;');
            say(step.chat.busy ? 'This chat is still running. Let it finish first.' : 'The current chat is kept.', 'font-size: 90%;', !step.chat.busy);
            let from = (data.tools[step.chat.tool] || {}).ai || step.chat.tool;
            if (step.chat.pid && from !== 'codex') add('Compact this chat', 'Shorten it with a summary', () => this._handoff({ compact: step.chat }, 'Finding chat…', { chat: step.chat }, r => this._go({ done: r.text })));
            for (let id in data.tools) {
                let t = data.tools[id];
                let ai = t.ai || id;
                let goes = id === step.chat.tool ? '' : ai === from ? ' (notes go to this account)' : ` (notes go to ${data.company[ai]})`;
                if (t.bin) add(t.name + goes, t.signedOut && ai !== id ? 'Signed out' : t.room, () => this._models(step.chat, id));
            }
            back = {};
        } else {
            say(`Select a ${data.tools[step.to].name} model`, 'font-weight: bold;');
            add('Default model', '', () => this._start(step, ''));
            for (let m of step.models) add(m.label, '', () => this._start(step, m.id));
            back = { chat: step.chat };
        }
        if (count) {
            this._box.add_child(this._scrollView(list, 140, 340));
        }
        let buttons = new St.BoxLayout({ style: 'spacing: 8px;' });
        if (back) buttons.add_child(this._button('Back', () => this._go(back)));
        buttons.add_child(this._button(step.done ? 'Close' : 'Cancel', () => this.menu.close()));
        this._box.add_child(buttons);
    }

    _handoff(request, wait, back, done) {
        let step = { wait };
        this._go(step);
        let fail = message => { if (this._step === step) this._go({ error: message, back }); };
        try {
            this._run('handoff.js', [JSON.stringify(request)], (out, err) => {
                if (this._step !== step) return; // cancelled
                let result = null;
                try { result = JSON.parse(out); } catch (e) { /* the message below says why */ }
                if (result) done(result); else fail(err.trim().split('\n')[0] || 'Something went wrong.');
            });
        } catch (e) { fail(e.message); }
    }

    _models(chat, to) {
        let { name, ai } = this._data.tools[to];
        let several = Object.values(this._data.tools).filter(t => ai && t.ai === ai).length > 1;
        this._handoff({ models: to }, `Loading ${name} models…`, { chat }, offer => this._go(offer.signedOut
            ? { error: `You are signed out of ${name}. ${several ? 'Sign in under Settings > Accounts in QuotaBoo' : `Run "${to} login" in a terminal`}, then try again.`, back: { chat } } : { chat, to, models: offer.models }));
    }

    _start({ chat, to }, model) {
        this._handoff({ start: { tool: chat.tool, id: chat.id, name: chat.name, busy: chat.busy, cwd: chat.path, to, model } }, 'Opening new chat…', { chat }, () => this.menu.close());
    }

    // Read from the file each time, so a change made in VS Code shows as soon as the popup opens.
    _config() {
        try {
            let dir = GLib.getenv('QUOTABOO_DATA_DIR') || GLib.get_home_dir() + '/.local/share/quotaboo';
            let [, bytes] = GLib.file_get_contents(dir + '/config.json');
            return JSON.parse(imports.byteArray.toString(bytes)) || {};
        } catch (e) { return {}; }
    }

    _workArea() {
        const monitor = Main.layoutManager?.findMonitorForActor(this.actor);
        const workspace = global.workspace_manager?.get_active_workspace() || global.screen?.get_active_workspace();
        return monitor && (workspace?.get_work_area_for_monitor(monitor.index) || monitor);
    }

    _scrollStyle(footerRoom, maxHeight = Infinity) {
        const height = this._workArea()?.height / global.ui_scale || 600;
        const room = Math.min(maxHeight, Math.max(32, Math.floor(height - footerRoom)));
        return `max-height: ${room}px;`;
    }

    _scrollView(box, footerRoom, maxHeight) {
        const scroll = new St.ScrollView({ style: this._scrollStyle(footerRoom, maxHeight), reactive: true, can_focus: true, x_fill: true, y_fill: false });
        scroll.set_policy(St.PolicyType.NEVER, St.PolicyType.AUTOMATIC);
        scroll.add_actor(box);
        return scroll;
    }

    _renderHome(data) {
        let { popup, privacy } = this._config();
        if (privacy) data = withoutNames(data);
        let compact = popup === 'compact';
        let width = this._workArea()?.width / global.ui_scale || 400;
        WIDTH = Math.min(compact ? 220 : 300, Math.max(140, Math.floor(width - 80)));
        let previous = this._homeScroll?.vscroll?.adjustment?.value || 0;
        if (this.menu.isOpen) this.menu.actor.grab_key_focus(); // see _renderStep
        this._box.destroy_all_children();
        let box = new St.BoxLayout({ vertical: true, style: 'spacing: 12px;' });
        if (!compact) this._buddy(data, box);
        let ids = Object.keys(data.tools).filter(id => this._shown(id));
        let visible = visibleTools(data.tools, ids);
        let told = new Set();
        let group;
        for (let id of ids) {
            let t = visible[id];
            let ai = t.ai || id;
            if (group !== ai && ids.filter(key => (data.tools[key].ai || key) === ai).length > 1) {
                box.add_child(this._label(ai[0].toUpperCase() + ai.slice(1), 'font-weight: bold;'));
            }
            group = ai;
            let live = t.limits.filter(l => !l.expired);
            if (box.get_n_children()) this._line(box);
            let name = new St.BoxLayout({ style: 'spacing: 8px;' });
            name.add(new St.Widget({ width: px(11), height: px(11), style: `background-color: ${COLORS[t.ai || id]}; border-radius: 3px;` }), { y_fill: false, y_align: St.Align.MIDDLE });
            const label = this._label(t.name, 'font-weight: bold; font-size: 110%;');
            label.width = px(Math.max(72, WIDTH - (t.plan && !compact ? 110 : 27)));
            label.clutter_text.single_line_mode = false;
            label.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
            label.clutter_text.line_wrap = true;
            label.clutter_text.line_wrap_mode = Pango.WrapMode?.WORD_CHAR || 0;
            name.add_child(label);
            this._row(box, name, t.plan && !compact ? this._label(t.plan[0].toUpperCase() + t.plan.slice(1) + ' plan', 'font-size: 90%;', true) : null);
            if (t.service && !t.service.ok && !told.has(t.ai || id)) {
                told.add(t.ai || id); // once for each AI
                this._row(box, this._label(`${t.name.split(' · ')[0]} is ${t.service.text}`, 'color: #fbb315;'));
            }
            if (t.sameAs) { this._row(box, this._label(`Same limits as ${t.sameAs}`, '', true)); continue; }
            for (let l of live) this._limit(box, t.ai || id, l, compact);
            if (!live.length) this._row(box, this._label(t.signedOut && t.ai !== id ? 'Signed out' : 'No current limit data', '', true));
        }
        let shown = id => this._on(id);
        let working = f => f.working.some(shown);
        let active = compact || privacy ? [] : data.folders.filter(f => f.activeTools.some(shown)).sort((a, b) => working(b) - working(a)).slice(0, 4);
        if (active.length) {
            this._line(box);
            this._row(box, this._label(active.some(working) ? 'Working now' : 'Used recently', 'font-weight: bold;'));
            for (let f of active) this._row(box, this._label(f.name), this._label(working(f) ? `● ${f.working.filter(shown).map(id => data.tools[id].name).join(', ')}` : f.agoLabel, 'font-size: 90%;', true));
        }
        let left = data.left && !compact ? data.left.lines.map(l => [l.label, l.items.filter(x => this._on(x.id))]).filter(([, items]) => items.length > 1) : [];
        if (left.length) this._line(box);
        for (let [label, items] of left) {
            let group = new St.BoxLayout({ vertical: true, style: 'spacing: 2px;' });
            group.add_child(this._label(label, 'font-size: 90%;', true));
            let text = this._label(items.map(x => `${x.name} ${x.value}`).join(' · '), 'font-weight: bold;');
            text.width = px(WIDTH);
            text.clutter_text.line_wrap = true;
            group.add_child(text);
            box.add_child(group);
        }
        let footer = new St.BoxLayout({ vertical: true, style: 'spacing: 8px;' });
        this._line(footer);
        let buttons = new St.BoxLayout({ vertical: WIDTH < 230 && !compact, style: 'spacing: 8px;' });
        if (!privacy) buttons.add_child(this._button(compact || WIDTH < 270 ? 'Continue' : 'Continue a chat', () => this._go({})));
        buttons.add_child(this._button('Refresh', b => { b.label = '…'; this._refresh(['--force']); }));
        if (!compact) buttons.add_child(this._button('Settings', () => { this.menu.close(); this.configureApplet(); }));
        footer.add_child(buttons);
        this._row(footer, this._label('Updated ' + data.updatedLabel.split(', ')[1], 'font-size: 90%;', true), this._button(compact ? 'Show more' : 'Show less', () => {
            this._run('settings.js', ['popup', compact ? 'normal' : 'compact'], () => { if (!this._step) this._renderHome(this._data); });
        }, 'padding: 3px 8px; font-size: 90%;', 0.12));
        if (box.get_n_children()) {
            const room = (WIDTH < 230 && !compact ? 135 : 76) + 62;
            const scroll = this._homeScroll = this._scrollView(box, room);
            this._box.add_child(scroll);
            if (previous) Mainloop.idle_add(() => {
                if (this._homeScroll === scroll && scroll.vscroll?.adjustment) scroll.vscroll.adjustment.value = previous;
                return false;
            });
        } else this._homeScroll = null;
        this._box.add_child(footer);
        if (this._homeScroll && footer.get_stage?.()) {
            const [, measured] = footer.get_preferred_height(px(WIDTH));
            if (measured > 0) this._homeScroll.style = this._scrollStyle(measured / global.ui_scale + 62);
        }
    }

    _buddy(data, box) {
        let b = data.buddy[Object.keys(data.tools).filter(id => this._shown(id)).join('+')] || data.buddy.all;
        let buddy = new St.BoxLayout({ width: px(WIDTH), style: 'spacing: 12px;' });
        buddy.add(new St.Icon({ gicon: new Gio.FileIcon({ file: Gio.File.new_for_path(b.file) }), icon_size: 48 }), { y_fill: false, y_align: St.Align.MIDDLE });
        let feeling = this._label(b.text, 'font-weight: bold;');
        feeling.clutter_text.line_wrap = true;
        buddy.add(feeling, { expand: true, y_fill: false, y_align: St.Align.MIDDLE });
        box.add_child(buddy);
    }
}

function main(metadata, orientation, panelHeight, instanceId) { return new QuotaBooApplet(metadata, orientation, panelHeight, instanceId); }
