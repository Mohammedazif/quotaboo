# A small window and a tray icon with a short text from QuotaBoo, for Windows PowerShell.
# It runs only while the lock beside that text holds its key.
# Only plain ASCII in this file: Windows PowerShell reads it in the local code page.
param([Parameter(Mandatory=$true)][string]$Snapshot, [Parameter(Mandatory=$true)][string]$Key)
$ErrorActionPreference = 'Stop'

# The text of a file, empty when it is gone, or null when it can't be read right now.
function Read-Text($file) {
  if (![IO.File]::Exists($file)) { return '' }
  try { return [IO.File]::ReadAllText($file) } catch { return $null }
}

try {
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing
  $lock = [IO.Path]::ChangeExtension($Snapshot, 'pid')
  $show = [IO.Path]::ChangeExtension($Snapshot, 'show')
  $owner = [Diagnostics.Process]::GetProcessById([int]$Key.Split('-')[0])
  $null = $owner.Handle # holds on to this very program, so another one with its number can't pass for it

  $form = New-Object System.Windows.Forms.Form
  $form.Text = 'QuotaBoo'
  $form.ClientSize = [Drawing.Size]::new(330,230)
  $form.MinimizeBox = $false
  $form.MaximizeBox = $false
  $form.ShowInTaskbar = $false
  $form.TopMost = $true
  $form.Font = [Drawing.Font]::new('Segoe UI',10)
  $label = New-Object System.Windows.Forms.Label
  $label.Dock = 'Fill'
  $label.Padding = [Windows.Forms.Padding]::new(12)
  $label.UseMnemonic = $false
  $label.Text = 'Waiting for a reading...'
  $form.Controls.Add($label)

  $open = {
    $form.Show()
    $form.TopMost = $true # to the front, also when it isn't kept there
    $form.TopMost = $pin.Checked
    $form.Activate()
  }
  $toggle = { if ($form.Visible) { $form.Hide() } else { & $open } }
  $quit = { $script:quitting = $true; $form.Close() }
  $menu = New-Object System.Windows.Forms.ContextMenuStrip
  $null = $menu.Items.Add('-')
  $menu.Items.Add('Show or hide monitor').add_Click($toggle)
  $pin = $menu.Items.Add('Always on top')
  $pin.Checked = $true
  $pin.CheckOnClick = $true
  $pin.add_CheckedChanged({ $form.TopMost = $pin.Checked })
  $menu.Items.Add('Quit QuotaBoo monitor').add_Click($quit)

  $tray = New-Object System.Windows.Forms.NotifyIcon
  $tray.Text = 'QuotaBoo'
  $bitmap = [Drawing.Bitmap]::new([IO.Path]::Combine($PSScriptRoot, '..', 'media', 'logo.png'))
  $tray.Icon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
  $form.Icon = $tray.Icon
  $tray.ContextMenuStrip = $menu
  $tray.add_DoubleClick($toggle)

  # The program is started hidden so that no console flashes up, and Windows applies that to its first window too.
  # Showing it a second time works.
  $form.add_Shown({ $form.Hide(); & $open })
  # Closing only hides it, and the tray icon brings it back.
  $form.add_FormClosing({ param($sender, $e)
    if (!$script:quitting -and $e.CloseReason -eq 'UserClosing') { $e.Cancel = $true; $form.Hide() }
  })

  $refresh = {
    $text = Read-Text $Snapshot
    if (!$text -or $text -eq $label.Text) { return }
    $label.Text = $text
    # The same text is at the top of the tray menu, line by line.
    while ($menu.Items[0] -isnot [Windows.Forms.ToolStripSeparator]) { $menu.Items.RemoveAt(0) }
    $at = 0
    foreach ($row in $text.Split("`n")) {
      if (!$row) { continue }
      $line = New-Object System.Windows.Forms.ToolStripMenuItem $row
      $line.Enabled = $false
      $menu.Items.Insert($at, $line)
      $at++
    }
  }
  $tick = {
    try {
      # Without its VS Code window nobody would keep it up to date.
      $held = Read-Text $lock
      if ($owner.HasExited -or ($null -ne $held -and $held -ne $Key)) { & $quit; return }
      if ([IO.File]::Exists($show)) { [IO.File]::Delete($show); & $open }
      & $refresh
    } catch { } # try again in a second
  }
  & $refresh
  $timer = New-Object System.Windows.Forms.Timer
  $timer.Interval = 1000
  $timer.add_Tick($tick)
  $tray.Visible = $true
  $timer.Start()
  [Windows.Forms.Application]::Run($form)
} catch {
  $problem = $_.Exception.GetBaseException().Message
} finally {
  if ($tray) { $tray.Visible = $false; $tray.Dispose() } # or the icon would stay in the tray
}
if ($problem) { [Console]::Error.WriteLine($problem); exit 1 }
