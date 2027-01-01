/**
 * Turns a review file into the list the script step reads, with no database and no request to Amazon.
 *   npm run reviews -- <file> --url https://www.amazon.com/dp/ASIN --out reviews.json
 */
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { importReviews } from '../src/services/reviewImport.ts';
import { formatReviewsForScripts } from '../src/services/scriptExport.ts';
import { resolveAmazonUrl } from '../src/utils/amazonUrlResolver.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { url: { type: 'string' }, out: { type: 'string' } },
});
if (!positionals[0]) {
  console.error('Usage: npm run reviews -- <file> --url <amazon product link> [--out reviews.json]');
  process.exit(2);
}
try {
  const target = values.url ? await resolveAmazonUrl(values.url) : null;
  const payload = importReviews(fs.readFileSync(positionals[0], 'utf8'), target);
  const savedAt = new Date();
  const json = formatReviewsForScripts(payload, payload.reviews.map((r) => ({ ...r, createdAt: savedAt })));
  if (values.out) fs.writeFileSync(values.out, json);
  else console.log(json);
  for (const note of [`${payload.reviews.length} ريفيو لمنتج ${payload.asin}`, ...payload.notes]) console.error(note);
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
