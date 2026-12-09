/** Display hints only: browsers do not expose a trustworthy computer name or serial number. */
export function describeLoginDevice(userAgent: string) {
  const ua = userAgent.slice(0, 512);
  const browserRules: [string, RegExp][] = [
    ['Edge', /(?:Edg|EdgA|EdgiOS)\/([\d.]+)/], ['Opera', /(?:OPR|OPiOS)\/([\d.]+)/],
    ['Firefox', /(?:Firefox|FxiOS)\/([\d.]+)/], ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
    ['Safari', /Version\/([\d.]+).*Safari\//],
  ];
  let browser: string | undefined;
  for (const [name, pattern] of browserRules) { const match = ua.match(pattern); if (match) { browser = `${name} ${match[1]}`; break; } }
  const ios = ua.match(/(?:CPU (?:iPhone )?OS|iPhone OS) ([\d_]+)/)?.[1]?.replaceAll('_', '.');
  const android = ua.match(/Android ([\d.]+)(?:;\s*(?:[a-z]{2}(?:-[A-Z]{2})?;\s*)?([^;)]+))?/);
  const mac = ua.match(/Mac OS X ([\d_]+)/)?.[1]?.replaceAll('_', '.');
  const platform = /iPad/.test(ua) ? `iPad · iPadOS ${ios ?? ''}`.trim()
    : /iPhone|iPod/.test(ua) ? `iPhone · iOS ${ios ?? ''}`.trim()
    : android ? `Android ${android[1]}` : /Windows NT 10/.test(ua) ? 'Windows 10 / 11'
    : /Windows NT 6\.3/.test(ua) ? 'Windows 8.1' : /Windows/.test(ua) ? 'Windows'
    : /Macintosh/.test(ua) ? `macOS ${mac ?? ''}`.trim() : /CrOS/.test(ua) ? 'ChromeOS'
    : /Linux/.test(ua) ? 'Linux' : undefined;
  const model = android?.[2]?.replace(/\s+Build\/.*/, '').trim();
  const form: 'phone' | 'tablet' | 'computer' | 'device' = /iPhone|Android.+Mobile/.test(ua) ? 'phone'
    : /iPad|Android/.test(ua) ? 'tablet' : /Windows|Macintosh|Linux|CrOS/.test(ua) ? 'computer' : 'device';
  return { platform, browser, form, model: model && model !== 'K' ? model : undefined };
}
