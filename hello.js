// Windows Hello through the built-in Windows Runtime API (UserConsentVerifier), called from
// PowerShell so no native module is needed. Returns 'Verified', 'Available', etc.
const { execFile } = require('child_process');

function runPs_(body, timeoutMs) {
  const script = [
    '$ErrorActionPreference="Stop"',
    'Add-Type -AssemblyName System.Runtime.WindowsRuntime',
    "$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]",
    '[void][Windows.Security.Credentials.UI.UserConsentVerifier,Windows.Security.Credentials.UI,ContentType=WindowsRuntime]',
    body
  ].join('; ');
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout: timeoutMs || 120000 }, (err, stdout) => resolve(err ? '' : String(stdout || '').trim()));
  });
}

function available() {
  if (process.platform !== 'win32') return Promise.resolve(false);
  return runPs_('$t=$asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]).Invoke($null,@([Windows.Security.Credentials.UI.UserConsentVerifier]::CheckAvailabilityAsync())); $t.Wait(); $t.Result', 20000)
    .then((r) => r === 'Available');
}

function verify(message) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const msg = String(message || 'Kestovi Console').replace(/['"`$]/g, '');
  return runPs_('$t=$asTask.MakeGenericMethod([Windows.Security.Credentials.UI.UserConsentVerificationResult]).Invoke($null,@([Windows.Security.Credentials.UI.UserConsentVerifier]::RequestVerificationAsync("' + msg + '"))); $t.Wait(); $t.Result')
    .then((r) => r === 'Verified');
}

module.exports = { available, verify };
