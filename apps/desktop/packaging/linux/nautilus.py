"""Send to Contrail in the context menu of GNOME's file manager.

Nautilus only takes additions through python3-nautilus, which apt installs along with the
package, and reads this after its next start."""

import subprocess

from gi.repository import GObject, Nautilus

KINDS = ("video/", "audio/", "image/")


class SendToContrail(GObject.GObject, Nautilus.MenuProvider):
    # Older versions pass the window as well.
    def get_file_items(self, *arguments):
        files = arguments[-1]
        if len(files) != 1 or files[0].is_directory():
            return []
        location = files[0].get_location()
        if not files[0].get_mime_type().startswith(KINDS) or not location.get_path():
            return []
        item = Nautilus.MenuItem(
            name="Contrail::send",
            label="Send to Contrail",
            icon="sh.contrail.Desktop",
        )
        item.connect("activate", lambda _: subprocess.Popen(["contrail", location.get_path()]))
        return [item]
