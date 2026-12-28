# What a person does at a computer with Windows, for src/windows.ts. Each line that comes in
# is a command, and each is answered with a line of JSON.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class Desk {
  [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
  delegate bool Found(IntPtr window, IntPtr to);
  [DllImport("user32.dll")] static extern bool EnumWindows(Found found, IntPtr to);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int x, int y, uint data, IntPtr extra);
  [DllImport("user32.dll")] static extern void keybd_event(byte key, byte scan, uint flags, IntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string kind, string name);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] static extern bool SystemParametersInfo(uint what, uint number, out Rect rect, uint how);
  public static Rect Room() { Rect room; SystemParametersInfo(48, 0, out room, 0); return room; }
  public static bool Show(string name, bool on) {
    var window = FindWindow(null, name);
    if (window != IntPtr.Zero) ShowWindow(window, on ? 8 : 0);
    return window != IntPtr.Zero;
  }
  public static string[] Windows() {
    var all = new List<string>();
    EnumWindows((window, to) => {
      var text = new StringBuilder(256);
      GetWindowText(window, text, 256);
      Rect r;
      GetWindowRect(window, out r);
      if (IsWindowVisible(window) && text.Length > 0) all.Add(text + "\t" + r.Left + "\t" + r.Top + "\t" + (r.Right - r.Left) + "\t" + (r.Bottom - r.Top));
      return true;
    }, IntPtr.Zero);
    return all.ToArray();
  }
  public static void Drag(int x, int y, int toX, int toY) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    mouse_event(2, 0, 0, 0, IntPtr.Zero);
    for (int step = 1; step <= 8; step++) {
      SetCursorPos(x + (toX - x) * step / 8, y + (toY - y) * step / 8); System.Threading.Thread.Sleep(25);
    }
    mouse_event(4, 0, 0, 0, IntPtr.Zero);
  }
  public static void RightClick(int x, int y) {
    SetCursorPos(x, y); System.Threading.Thread.Sleep(60);
    mouse_event(8, 0, 0, 0, IntPtr.Zero); mouse_event(16, 0, 0, 0, IntPtr.Zero);
  }
  public static void Keys(byte[] keys) {
    foreach (var key in keys) keybd_event(key, 0, 0, IntPtr.Zero);
    Array.Reverse(keys);
    foreach (var key in keys) keybd_event(key, 0, 2, IntPtr.Zero);
  }
}
'@
[void][Desk]::SetProcessDpiAwarenessContext([IntPtr](-4))

function Answer($what) { [Console]::Out.WriteLine((ConvertTo-Json -Compress -Depth 4 -InputObject $what)); [Console]::Out.Flush() }

# Everything on the taskbar and in the menus that has this name.
function Find([string]$name) {
    $condition = New-Object Windows.Automation.PropertyCondition ([Windows.Automation.AutomationElement]::NameProperty), $name
    [Windows.Automation.AutomationElement]::RootElement.FindFirst([Windows.Automation.TreeScope]::Descendants, $condition)
}

while ($null -ne ($line = [Console]::In.ReadLine())) {
    # In lists: PowerShell makes a word out of a list of one, and its first letter out of that.
    $words = @($line -split "`t")
    $word = $words[0]
    $rest = @($words | Select-Object -Skip 1)
    try {
        switch ($word) {
            'shot' {
                $size = New-Object Drawing.Size ([Desk]::GetSystemMetrics(0)), ([Desk]::GetSystemMetrics(1))
                $picture = New-Object Drawing.Bitmap $size.Width, $size.Height
                $pen = [Drawing.Graphics]::FromImage($picture)
                $pen.CopyFromScreen(0, 0, 0, 0, $size)
                $picture.Save($rest[0]); $pen.Dispose(); $picture.Dispose()
                Answer @{ width = $size.Width; height = $size.Height }
            }
            'windows' {
                $all = @([Desk]::Windows() | ForEach-Object { $name, $x, $y, $width, $height = $_ -split "`t"; @{ name = $name; x = [int]$x; y = [int]$y; width = [int]$width; height = [int]$height } })
                Answer @{ windows = $all }
            }
            'room' { $room = [Desk]::Room(); Answer @{ x = $room.Left; y = $room.Top; width = $room.Right - $room.Left; height = $room.Bottom - $room.Top } }
            'keys' { [Desk]::Keys([byte[]]($rest | ForEach-Object { [int]$_ })); Answer @{} }
            'drag' { [Desk]::Drag([int]$rest[0], [int]$rest[1], [int]$rest[2], [int]$rest[3]); Answer @{} }
            'right' { [Desk]::RightClick([int]$rest[0], [int]$rest[1]); Answer @{} }
            'find' {
                $found = Find $rest[0]
                if ($found) { $box = $found.Current.BoundingRectangle; Answer @{ x = [int]$box.X; y = [int]$box.Y; width = [int]$box.Width; height = [int]$box.Height; kind = $found.Current.ClassName } }
                else { Answer @{} }
            }
            'show' { Answer @{ there = [Desk]::Show($rest[0], $rest[1] -eq 'on') } }
            'verbs' {
                $file = Get-Item $rest[0]
                $item = (New-Object -ComObject Shell.Application).NameSpace($file.DirectoryName).ParseName($file.Name)
                $verbs = @($item.Verbs() | ForEach-Object { $_.Name })
                if ($rest[1]) { ($item.Verbs() | Where-Object { $_.Name -eq $rest[1] }).DoIt() }
                Answer @{ verbs = $verbs }
            }
            default { Answer @{ error = "no such command: $word" } }
        }
    } catch { Answer @{ error = "$_" } }
}
