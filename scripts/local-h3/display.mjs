// Supplement missing DRM data and Intel Mac reports without treating a display
// name alone as evidence of Vulkan support or changing engine selection.
function detectDisplay(platform, safeExec) {
  if (platform === 'win32') return; // Already queried through CIM.
  const output = platform === 'darwin'
    ? safeExec('system_profiler', ['SPDisplaysDataType'])
    : safeExec('lspci', ['-nn']);
  let candidate;
  for (const line of output.split(/\r?\n/)) {
    const name = line.match(/(?:VGA compatible controller|3D controller|Display controller|Chipset Model)(?: \[\w+\])?:\s*(.+)/i)?.[1];
    if (!name) continue;
    const vendor = /\b(AMD|Radeon|Advanced Micro Devices)\b/i.test(name) ? 'amd'
      : /\bIntel\b/i.test(name) ? 'intel' : undefined;
    if (!vendor) continue;
    const display = { vendor, name };
    if (/\bArc\b|\bRadeon(?:\(TM\))? (?:RX|Pro)\b/i.test(name)) return display;
    candidate ??= display;
  }
  return candidate;
}

export function describeDisplay(hardware, evalResult, safeExec) {
  if (hardware.gpuVendor === 'unknown') {
    const display = detectDisplay(hardware.platform, safeExec);
    if (display) {
      hardware.gpuVendor = display.vendor;
      hardware.gpuName = display.name;
    }
  }
  if (evalResult.recommendationCode === 'hardware_below_threshold' &&
      (hardware.gpuVendor === 'amd' || hardware.gpuVendor === 'intel')) {
    evalResult.summary = `${hardware.gpuName} detected. ${evalResult.summary}`;
  }
}

export function printPretty(report, displayName) {
  const c = process.stdout.isTTY
    ? {
        reset: '\x1b[0m',
        bold: '\x1b[1m',
        dim: '\x1b[2m',
        green: '\x1b[32m',
        yellow: '\x1b[33m',
        cyan: '\x1b[36m',
        red: '\x1b[31m',
      }
    : { reset: '', bold: '', dim: '', green: '', yellow: '', cyan: '', red: '' };

  const hw = report.hardware;
  console.log(`\n${c.bold}${c.cyan}${displayName} Local MiniMax H3 Doctor${c.reset}`);
  console.log(`${c.dim}Checked at ${report.checkedAt}${c.reset}\n`);

  console.log(`${c.bold}Hardware${c.reset}`);
  console.log(`  Platform : ${hw.platform} (${hw.arch})`);
  if (hw.cpuModel) console.log(`  CPU      : ${hw.cpuModel}`);
  console.log(`  Memory   : ${hw.totalRamGb} GB RAM  |  Free Disk: ${hw.freeDiskGb} GB`);
  if (hw.gpuVendor === 'nvidia') {
    console.log(`  GPU      : ${hw.gpuName} (${hw.vramGb} GB VRAM, Compute ${hw.computeCapability || 'unknown'})`);
  } else if (hw.appleSilicon) {
    console.log(`  GPU      : ${hw.gpuName || 'Apple Silicon'} (Unified Memory ${hw.totalRamGb} GB)`);
  } else {
    console.log(`  GPU      : ${hw.gpuName || 'None / Unsupported GPU detected'}`);
  }

  console.log(`\n${c.bold}Local Services${c.reset}`);
  for (const svc of report.services) {
    const statusIcon = svc.running
      ? `${c.green}● RUNNING${c.reset}`
      : svc.installed
        ? `${c.yellow}◐ INSTALLED${c.reset}`
        : `${c.dim}○ NOT FOUND${c.reset}`;
    const ep = svc.endpoint ? ` (${svc.endpoint})` : '';
    console.log(`  ${svc.engine.padEnd(10)} ${statusIcon}${ep} ${c.dim}${svc.detail || ''}${c.reset}`);
  }

  console.log(`\n${c.bold}Recommendation${c.reset}`);
  const badge = report.canRunLocally ? `${c.green}LOCAL READY${c.reset}` : `${c.yellow}CLOUD FALLBACK${c.reset}`;
  console.log(`  Status   : ${badge}  (engine: ${report.recommendedEngine})`);
  console.log(`  Summary  : ${report.summary}`);
  if (report.canRunLocally) {
    console.log(`\n${c.bold}Next Steps${c.reset}`);
    if (report.activeEndpoint) {
      console.log(`  Connect  : node scripts/local-h3/register-h3.mjs --base-url "${report.activeEndpoint}" --engine ${report.activeEngine}`);
    } else {
      console.log(`  Setup    : ${report.setupCommand}`);
      console.log(`  CN Mirror: ${report.cnSetupCommand}`);
      console.log(`  Start    : ${report.startCommand}`);
    }
  }
  console.log('');
}
