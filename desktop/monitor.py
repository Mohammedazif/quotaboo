"""Small GTK window with a short text from QuotaBoo. It runs only while the lock beside that text holds its key."""
import os
import sys
from pathlib import Path

# Only X11 can keep a window on top, so that is tried first, also in a Wayland session.
os.environ.setdefault('GDK_BACKEND', 'x11,*')
try:
    import gi
    gi.require_version('Gtk', '3.0')
    from gi.repository import GLib
    GLib.set_prgname('QuotaBoo')  # the name in the task bar
    from gi.repository import Gdk, Gtk
except (ImportError, ValueError):
    sys.exit('It needs GTK 3 for Python. On Ubuntu and Mint: sudo apt install python3-gi gir1.2-gtk-3.0')


def read(file):
    """The text of a file, empty when it is gone, or None when it can't be read right now."""
    try:
        return file.read_text(encoding='utf8')
    except FileNotFoundError:
        return ''
    except (OSError, ValueError):
        return None


def run(file, key):
    display = Gdk.Display.get_default()
    if not display:
        sys.exit('It needs a desktop session.')
    owner = int(key.split('-')[0])
    lock, show = file.with_suffix('.pid'), file.with_suffix('.show')

    window = Gtk.Window(title='QuotaBoo')
    window.set_default_size(280, 200)
    window.set_border_width(16)
    try:
        window.set_icon_from_file(str(Path(__file__).resolve().parent.parent / 'media' / 'logo.png'))
    except GLib.Error:
        pass  # it works without a picture
    window.connect('destroy', Gtk.main_quit)
    box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=12)
    text = Gtk.Label(xalign=0, yalign=0)
    box.pack_start(text, True, True, 0)
    if 'X11' in type(display).__name__:
        pin = Gtk.CheckButton(label='Always on top')
        pin.connect('toggled', lambda b: window.set_keep_above(b.get_active()))
        pin.set_active(True)
        box.pack_end(pin, False, False, 0)
    window.add(box)

    def wanted():
        # Without its VS Code window nobody would keep it up to date.
        return os.getppid() == owner and read(lock) in (key, None)

    def update():
        if not wanted():
            Gtk.main_quit()
            return False
        try:
            show.unlink()
            window.present()
        except OSError:
            pass  # nobody asked for it
        now = read(file)
        if now and now != text.get_text():
            text.set_text(now)
        return True

    if wanted():
        text.set_text(read(file) or 'Waiting for a reading…')
        window.show_all()
        GLib.timeout_add_seconds(1, update)
        Gtk.main()


if __name__ == '__main__':
    run(Path(sys.argv[1]), sys.argv[2])
