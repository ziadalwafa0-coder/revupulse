import { readProductPage } from './amazonPage.ts';
import { ExtractedProductPayload, ReviewSourceError, ReviewTarget } from './reviewTypes.ts';
import { parseRobots, Robots, robotsAllow } from './robots.ts';

export interface ReviewDataProvider {
  readonly name: string;
  extractProductReviews(target: ReviewTarget): Promise<ExtractedProductPayload>;
}

const AGENT = 'RevuPulse';
const MAX_BYTES = 8 * 1024 * 1024;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Opens the one product page that was asked for, under this app's own name, where robots.txt allows it.
 * No cookies, no browser disguise, no retries: the first refusal ends the job and is reported as a refusal.
 */
export class LiveAmazonProvider implements ReviewDataProvider {
  public readonly name = 'amazon-live';
  private readonly fetcher: typeof fetch;
  private readonly gapMs: number;
  private robots = new Map<string, { at: number; value: Robots }>();
  private queue: Promise<unknown> = Promise.resolve();
  private nextAt = 0;

  constructor(options: { fetcher?: typeof fetch; gapMs?: number } = {}) {
    this.fetcher = options.fetcher ?? fetch;
    this.gapMs = options.gapMs ?? 5000;
  }

  /** One request at a time, with a pause between them. */
  private get(url: string, delayMs = 0) {
    const run = this.queue.then(async () => {
      await sleep(Math.max(0, this.nextAt - Date.now()));
      try {
        const response = await this.fetcher(url, {
          redirect: 'manual',
          signal: AbortSignal.timeout(25000),
          headers: { 'User-Agent': `${AGENT}/1.0`, Accept: 'text/html,text/plain', 'Accept-Language': 'en' },
        });
        const body = await response.text();
        if (body.length > MAX_BYTES) throw new ReviewSourceError('UNREADABLE', 'الصفحة أكبر من المسموح.');
        return { status: response.status, location: response.headers.get('location'), body };
      } catch (error) {
        if (error instanceof ReviewSourceError) throw error;
        throw new ReviewSourceError('NETWORK', 'تعذر الاتصال بأمازون.');
      } finally {
        this.nextAt = Date.now() + Math.max(this.gapMs, delayMs);
      }
    });
    this.queue = run.catch(() => {});
    return run;
  }

  private async rules(home: string): Promise<Robots> {
    const known = this.robots.get(home);
    if (known && Date.now() - known.at < 12 * 3600_000) return known.value;
    const { status, body } = await this.get(`${home}/robots.txt`);
    refuseStatus(status);
    // Only "there is no such file" means no rules. Any other answer means we do not know, so we stay out.
    if (status !== 200 && status !== 404 && status !== 410) {
      throw new ReviewSourceError('ROBOTS', `تعذر قراءة robots.txt (${status})، فمفتحناش أي صفحة.`);
    }
    const value = parseRobots(status === 200 ? body : '', AGENT);
    this.robots.set(home, { at: Date.now(), value });
    return value;
  }

  public async extractProductReviews(target: ReviewTarget): Promise<ExtractedProductPayload> {
    const home = `https://www.${target.marketplace}`;
    const robots = await this.rules(home);
    let url = new URL(`/dp/${target.asin}`, home);
    for (let hop = 0; hop < 4; hop++) {
      if (!robotsAllow(robots, url.pathname + url.search)) {
        throw new ReviewSourceError('ROBOTS', `ملف robots.txt في ${target.marketplace} بيمنع البرامج من الصفحة دي، فمفتحناهاش.`);
      }
      const { status, location, body } = await this.get(url.href, robots.delayMs);
      if (status >= 300 && status < 400) {
        url = new URL(location || '/', url);
        if (url.pathname.startsWith('/ap/')) throw new ReviewSourceError('LOGIN_WALL', 'أمازون حوّلنا لتسجيل الدخول، فتوقفنا.');
        if (url.pathname.startsWith('/errors/')) throw new ReviewSourceError('CAPTCHA', 'أمازون حوّلنا لصفحة تحقق، فتوقفنا.');
        if (url.origin !== home) throw new ReviewSourceError('BLOCKED', 'أمازون حوّلنا بره المتجر، فتوقفنا.');
        continue;
      }
      if (status === 404 || status === 410) throw new ReviewSourceError('NOT_FOUND', `المنتج مش موجود في ${target.marketplace}.`);
      refuseStatus(status);
      if (status !== 200) throw new ReviewSourceError('NETWORK', `أمازون رد بالكود ${status}.`);
      const payload = readProductPage(body, target, 'live');
      if (!payload.reviews.length) {
        throw new ReviewSourceError('NO_REVIEWS', 'الصفحة اتفتحت بس مفيهاش ريفيوهات مكتوبة للمنتج ده.');
      }
      return payload;
    }
    throw new ReviewSourceError('BLOCKED', 'تحويلات متكررة من أمازون، فتوقفنا.');
  }
}

function refuseStatus(status: number) {
  if (status === 401) throw new ReviewSourceError('LOGIN_WALL', 'أمازون طلب تسجيل دخول (401)، فتوقفنا.');
  if (status === 429) throw new ReviewSourceError('RATE_LIMITED', 'أمازون طلب تقليل الطلبات (429)، فتوقفنا.');
  if (status === 403 || status === 503) throw new ReviewSourceError('BLOCKED', `أمازون رفض الطلب (${status})، فتوقفنا.`);
}

/** Off unless the owner sets AMAZON_LIVE=on, because Amazon's conditions of use restrict automated reading. */
export const isLiveReadingOn = () => process.env.AMAZON_LIVE === 'on';

let live: LiveAmazonProvider | undefined;
export function getReviewDataProvider(): ReviewDataProvider {
  if (!isLiveReadingOn()) {
    throw new ReviewSourceError(
      'LIVE_OFF',
      'القراءة المباشرة من أمازون مقفولة، فمبعتناش أي طلب. ضيف الريفيوهات من «استيراد ريفيوهات».'
    );
  }
  return (live ??= new LiveAmazonProvider());
}
