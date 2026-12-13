

const VARIABLES = ['ownerdomain', 'managerdomain', 'contact', 'subdomain', 'inventorypartnerdomain'];

export function looksLikeHtml(text) {
  return /<(!doctype|html|head|body)\b/i.test(String(text).slice(0, 2000));
}

export function parseAdsTxt(text) {
  const records = [];
  const variables = {};
  const errors = [];

  String(text).split(/\r?\n/).forEach((rawLine, idx) => {
    const line = rawLine.replace(/#.*/, '').trim();
    if (!line) return;

    // variables first: NAME=value (no commas before the =)
    const eq = line.indexOf('=');
    if (eq > 0 && !line.slice(0, eq).includes(',')) {
      const name = line.slice(0, eq).trim().toLowerCase();
      const value = line.slice(eq + 1).trim();
      if (VARIABLES.includes(name)) {
        (variables[name] ||= []).push(value.toLowerCase());
      } else {
        errors.push({ line: idx + 1, text: rawLine.trim(), why: `unknown variable ${name}` });
      }
      return;
    }

    const fields = line.split(';')[0].split(',').map(f => f.trim());
    if (fields.length < 3) {
      errors.push({ line: idx + 1, text: rawLine.trim(), why: 'not enough fields' });
      return;
    }
    const [system, sellerId, rel, certId] = fields;
    const relationship = rel.toUpperCase();
    if (!['DIRECT', 'RESELLER'].includes(relationship)) {
      errors.push({ line: idx + 1, text: rawLine.trim(), why: `bad relationship "${rel}"` });
      return;
    }
    records.push({
      line: idx + 1,
      system: system.toLowerCase().replace(/^www\./, ''),
      sellerId: sellerId,
      relationship,
      certId: certId || null,
    });
  });

  return { records, variables, errors };
}

export function summarize(parsed) {
  const { records } = parsed;
  const direct = records.filter(r => r.relationship === 'DIRECT');
  const systems = new Set(records.map(r => r.system));
  return {
    lines: records.length,
    direct: direct.length,
    reseller: records.length - direct.length,
    reseller_pct: records.length ? Math.round((100 * (records.length - direct.length)) / records.length) : 0,
    ad_systems: systems.size,
    invalid_lines: parsed.errors.length,
  };
}
