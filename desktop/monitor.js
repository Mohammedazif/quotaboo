// A small window and a menu bar item with a short text from QuotaBoo, for JavaScript for Automation on macOS.
// It runs only while the lock beside that text holds its key.
// Here a method without arguments is called by its name alone, $() is nil, and a long number arrives as text.
ObjC.import('AppKit');
ObjC.bindFunction('getppid', ['int', []]);

// These stay in memory for as long as the script runs.
let app, monitor, label, item, menu, pin, target, timer;
let file, lock, show, key, shown, rows = 0, pinned = true;

// The text of a file, or undefined when it is gone.
const read = path => ObjC.unwrap($.NSString.stringWithContentsOfFileEncodingError(path, $.NSUTF8StringEncoding, $()));

function entry(title, action) {
  const made = $.NSMenuItem.alloc.init;
  made.title = title;
  if (action) { made.target = target; made.action = action; }
  return made;
}
function update() {
  // Without its VS Code window nobody would keep it up to date.
  if (Number($.getppid()) !== parseInt(key, 10) || read(lock) !== key) { app.terminate($()); return; }
  if ($.NSFileManager.defaultManager.removeItemAtPathError(show, $())) monitor.orderFrontRegardless;
  const text = read(file);
  if (!text || text === shown) return;
  shown = text;
  label.stringValue = text;
  // The same text is at the top of the menu, line by line.
  for (; rows; rows--) menu.removeItemAtIndex(0);
  for (const row of text.split('\n').filter(Boolean)) menu.insertItemAtIndex(entry(row), rows++);
}
function toggle() {
  if (monitor.isVisible) monitor.orderOut($()); else monitor.orderFrontRegardless;
}
function changePin() {
  pinned = !pinned;
  pin.state = pinned ? 1 : 0;
  monitor.level = pinned ? 3 : 0; // floating or normal
}
function finish() { app.terminate($()); }

function run(args) {
  [file, key] = args;
  lock = file.replace(/txt$/, 'pid');
  show = file.replace(/txt$/, 'show');
  app = $.NSApplication.sharedApplication;
  app.setActivationPolicy(1); // in the menu bar only, not in the Dock
  const action = implementation => ({ types: ['void', ['id']], implementation });
  ObjC.registerSubclass({
    name: 'QuotaBooMonitor',
    methods: { 'update:': action(update), 'toggle:': action(toggle), 'changePin:': action(changePin), 'finish:': action(finish) },
  });
  target = $.QuotaBooMonitor.alloc.init;

  // With a title and a close button. Closing only hides it, and the menu brings it back.
  monitor = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0, 0, 320, 215), 3, 2, false);
  monitor.title = 'QuotaBoo';
  monitor.releasedWhenClosed = false;
  monitor.level = 3;
  monitor.center;
  label = $.NSTextField.wrappingLabelWithString('Waiting for a reading…');
  label.setFrame($.NSMakeRect(16, 12, 288, 188));
  label.font = $.NSFont.systemFontOfSize(14);
  monitor.contentView.addSubview(label);

  menu = $.NSMenu.alloc.init;
  menu.addItem($.NSMenuItem.separatorItem);
  menu.addItem(entry('Show or hide monitor', 'toggle:'));
  menu.addItem(pin = entry('Always on top', 'changePin:'));
  menu.addItem(entry('Quit QuotaBoo monitor', 'finish:'));
  pin.state = 1;
  item = $.NSStatusBar.systemStatusBar.statusItemWithLength(-1);
  item.button.title = 'QuotaBoo';
  item.menu = menu;

  update();
  timer = $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(1, target, 'update:', $(), true);
  monitor.orderFrontRegardless;
  app.run;
}
