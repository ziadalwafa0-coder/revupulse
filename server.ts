import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dotenv from 'dotenv';
import {
  AuthRequest,
  requireAuth,
  resolveWorkspaceUser,
} from './src/middleware/auth.ts';
import {
  createExtractionJobAndChargeCredit,
  createImportJob,
  getJobWithProductAndReviews,
  getUserDashboardData,
  updateProductAiSummary,
  updateSubscriptionPlanAndCredits,
  upsertProductAndReviews,
} from './src/db/repository.ts';
import { executeExtractionJob } from './src/services/jobRunner.ts';
import {
  formatReviewsToCsv,
  formatReviewsToExcelXml,
  formatReviewsToJson,
} from './src/utils/exportFormatters.ts';
import { generateAiReviewSummary } from './src/services/aiSummaryService.ts';
import { AmazonUrlResolutionError, resolveAmazonUrl } from './src/utils/amazonUrlResolver.ts';
import { importReviews, MAX_IMPORT_BYTES } from './src/services/reviewImport.ts';
import { isLiveReadingOn } from './src/services/reviewProvider.ts';
import { ReviewSourceError } from './src/services/reviewTypes.ts';
import { formatReviewsForScripts } from './src/services/scriptExport.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Saved pages and review files are bigger than every other request, so only this route accepts them.
  app.post(
    '/api/import',
    express.json({ limit: MAX_IMPORT_BYTES * 2 }),
    resolveWorkspaceUser,
    async (req: AuthRequest, res) => {
      const text = typeof req.body?.text === 'string' ? req.body.text : '';
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!text.trim()) {
        return res.status(400).json({ error: 'الصق الريفيوهات أو اختار ملف الأول.', code: 'EMPTY_IMPORT' });
      }
      if (Buffer.byteLength(text) > MAX_IMPORT_BYTES) {
        return res.status(413).json({ error: 'الملف أكبر من 12 ميجا.', code: 'TOO_LARGE' });
      }
      try {
        const payload = importReviews(text, url ? await resolveAmazonUrl(url) : null);
        const product = await upsertProductAndReviews(payload);
        const job = await createImportJob({
          userId: req.dbUser!.id,
          productId: product.id,
          sourceUrl: payload.canonicalUrl,
          asin: payload.asin,
          marketplace: payload.marketplace,
          totalReviews: product.totalReviews,
          notes: payload.notes,
        });
        res.status(201).json({ jobId: job.id, imported: payload.reviews.length, total: product.totalReviews, notes: payload.notes });
      } catch (error: any) {
        if (error instanceof ReviewSourceError || error instanceof AmazonUrlResolutionError) {
          return res.status(422).json({ error: error.message, code: error.code });
        }
        console.error('Error in POST /api/import:', error);
        res.status(500).json({ error: 'تعذر حفظ الريفيوهات.' });
      }
    }
  );

  app.use(express.json({ limit: '1mb' }));

  // 1. Strict Firebase Authenticated Profile Endpoint
  app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const dbUser = req.dbUser!;
      const dashboard = await getUserDashboardData(dbUser.id);
      res.json({
        user: dbUser,
        ...dashboard,
      });
    } catch (error: any) {
      console.error('Error in /api/auth/me:', error);
      res.status(500).json({ error: error.message || 'Failed to load profile' });
    }
  });

  // 2. Workspace Bootstrap & History / Credits Endpoint
  app.get('/api/workspace', resolveWorkspaceUser, async (req: AuthRequest, res) => {
    try {
      const dbUser = req.dbUser!;
      const dashboard = await getUserDashboardData(dbUser.id);

      // Load the latest completed job details so the user can inspect a product immediately if desired
      let latestCompletedBundle = null;
      const latestCompleted = dashboard.recentJobs.find(
        (j) => j.status === 'completed' && j.productId
      );
      if (latestCompleted) {
        latestCompletedBundle = await getJobWithProductAndReviews(
          latestCompleted.id
        );
      }

      res.json({
        user: dbUser,
        ...dashboard,
        latestCompletedBundle,
        liveReading: isLiveReadingOn(),
      });
    } catch (error: any) {
      console.error('Error in /api/workspace:', error);
      res
        .status(500)
        .json({ error: error.message || 'Failed to load workspace data.' });
    }
  });

  // 3. Core URL-Only Review Extraction Endpoint (POST /api/extract)
  app.post('/api/extract', resolveWorkspaceUser, async (req: AuthRequest, res) => {
    try {
      const dbUser = req.dbUser!;
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      const forceRefresh = Boolean(req.body?.forceRefresh);

      if (!rawUrl) {
        return res.status(400).json({
          error: 'Please paste an Amazon product URL to extract reviews.',
          code: 'EMPTY_URL',
        });
      }

      const { job, creditsRemaining } = await createExtractionJobAndChargeCredit({
        userId: dbUser.id,
        sourceUrl: rawUrl,
        creditsToCharge: 1,
      });

      // Trigger non-blocking async job execution
      setImmediate(() => {
        executeExtractionJob({
          jobId: job.id,
          userId: dbUser.id,
          sourceUrl: rawUrl,
          forceRefresh,
        }).catch((err) => {
          console.error(`Background job #${job.id} error:`, err);
        });
      });

      res.status(202).json({
        jobId: job.id,
        status: job.status,
        creditsRemaining,
      });
    } catch (error: any) {
      if (error?.message === 'INSUFFICIENT_CREDITS') {
        return res.status(402).json({
          error:
            'Insufficient extraction credits remaining. Upgrade or top up your plan in Billing.',
          code: 'INSUFFICIENT_CREDITS',
        });
      }
      console.error('Error in POST /api/extract:', error);
      res
        .status(500)
        .json({ error: error.message || 'Failed to initiate extraction job.' });
    }
  });

  // 4. Live Job Status & Results Polling Endpoint (GET /api/jobs/:id)
  app.get('/api/jobs/:id', resolveWorkspaceUser, async (req: AuthRequest, res) => {
    try {
      const jobId = Number(req.params.id);
      if (!Number.isInteger(jobId) || jobId <= 0) {
        return res.status(400).json({ error: 'Invalid job ID.' });
      }

      const bundle = await getJobWithProductAndReviews(jobId);
      if (!bundle) {
        return res.status(404).json({ error: 'Extraction job not found.' });
      }

      const dashboard = await getUserDashboardData(req.dbUser!.id);
      res.json({
        ...bundle,
        creditsRemaining: dashboard.subscription?.creditsRemaining ?? 0,
      });
    } catch (error: any) {
      console.error('Error in GET /api/jobs/:id:', error);
      res
        .status(500)
        .json({ error: error.message || 'Failed to fetch job status.' });
    }
  });

  // 5. One-Click Export Endpoint: CSV, Excel (.xlsx), and JSON (GET /api/export/:jobId)
  app.get(
    '/api/export/:jobId',
    resolveWorkspaceUser,
    async (req: AuthRequest, res) => {
      try {
        const jobId = Number(req.params.jobId);
        if (!Number.isInteger(jobId) || jobId <= 0) {
          return res.status(400).json({ error: 'Invalid job ID.' });
        }

        const format = String(req.query.format || 'csv').toLowerCase();
        const starFilter = req.query.rating ? Number(req.query.rating) : null;
        const verifiedOnly = req.query.verified === 'true';
        const hasMediaOnly = req.query.hasMedia === 'true';
        const searchKeyword = String(req.query.search || '')
          .trim()
          .toLowerCase();

        const bundle = await getJobWithProductAndReviews(jobId);
        if (!bundle || !bundle.product) {
          return res
            .status(404)
            .json({ error: 'Completed product reviews not found for export.' });
        }

        let filtered = [...bundle.reviews];
        if (starFilter && starFilter >= 1 && starFilter <= 5) {
          filtered = filtered.filter((r) => r.rating === starFilter);
        }
        if (verifiedOnly) {
          filtered = filtered.filter((r) => r.verifiedPurchase);
        }
        if (hasMediaOnly) {
          filtered = filtered.filter(
            (r) => Array.isArray(r.mediaUrls) && r.mediaUrls.length > 0
          );
        }
        if (searchKeyword) {
          filtered = filtered.filter(
            (r) =>
              r.title?.toLowerCase().includes(searchKeyword) ||
              r.body.toLowerCase().includes(searchKeyword) ||
              r.reviewerName?.toLowerCase().includes(searchKeyword) ||
              (r.variant && r.variant.toLowerCase().includes(searchKeyword))
          );
        }

        const fileBase = `amazon-reviews-${bundle.product.asin}-${bundle.product.marketplace}`;

        if (format === 'scripts') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Disposition', `attachment; filename="script-reviews-${bundle.product.asin}.json"`);
          return res.send(formatReviewsForScripts(bundle.product, filtered));
        }

        if (format === 'json') {
          const payload = formatReviewsToJson(bundle.product, filtered);
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${fileBase}.json"`
          );
          return res.send(payload);
        }

        if (format === 'xlsx' || format === 'excel') {
          const xmlPayload = formatReviewsToExcelXml(bundle.product, filtered);
          res.setHeader(
            'Content-Type',
            'application/vnd.ms-excel; charset=utf-8'
          );
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="${fileBase}.xls"`
          );
          return res.send(xmlPayload);
        }

        const csvPayload = formatReviewsToCsv(bundle.product, filtered);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="${fileBase}.csv"`
        );
        return res.send(csvPayload);
      } catch (error: any) {
        console.error('Error in GET /api/export/:jobId:', error);
        res
          .status(500)
          .json({ error: error.message || 'Failed to export reviews.' });
      }
    }
  );

  // 6. Modular AI Review Summary Endpoint (POST /api/jobs/:jobId/ai-summary)
  app.post(
    '/api/jobs/:jobId/ai-summary',
    resolveWorkspaceUser,
    async (req: AuthRequest, res) => {
      try {
        const jobId = Number(req.params.jobId);
        if (!Number.isInteger(jobId) || jobId <= 0) {
          return res.status(400).json({ error: 'Invalid job ID.' });
        }

        const bundle = await getJobWithProductAndReviews(jobId);
        if (!bundle || !bundle.product) {
          return res
            .status(404)
            .json({ error: 'Product not found for AI summary.' });
        }

        const { summary, source } = await generateAiReviewSummary(
          bundle.product.title ?? bundle.product.asin,
          bundle.reviews
        );

        await updateProductAiSummary(bundle.product.id, summary);
        res.json({ summary, source });
      } catch (error: any) {
        console.error('Error in POST /api/jobs/:jobId/ai-summary:', error);
        res.status(500).json({
          error: error.message || 'Failed to generate AI review summary.',
        });
      }
    }
  );

  // 7. SaaS Billing: Stripe Checkout / Plan Upgrade & Webhook Simulation
  app.post(
    '/api/billing/checkout',
    resolveWorkspaceUser,
    async (req: AuthRequest, res) => {
      try {
        const dbUser = req.dbUser!;
        const plan = req.body?.plan as 'starter' | 'pro' | 'scale';
        if (!['starter', 'pro', 'scale'].includes(plan)) {
          return res.status(400).json({ error: 'Invalid subscription plan.' });
        }

        const creditsByPlan: Record<'starter' | 'pro' | 'scale', number> = {
          starter: 100,
          pro: 500,
          scale: 2500,
        };

        const updatedSub = await updateSubscriptionPlanAndCredits({
          userId: dbUser.id,
          plan,
          creditsDelta: creditsByPlan[plan],
          reason: `Stripe Checkout Webhook (checkout.session.completed) — Upgraded to ${plan.toUpperCase()} Plan (+${creditsByPlan[plan]} credits)`,
        });

        const dashboard = await getUserDashboardData(dbUser.id);
        res.json({
          subscription: updatedSub,
          ledger: dashboard.ledger,
          message: `Successfully activated ${plan.toUpperCase()} plan and credited +${creditsByPlan[plan]} extraction credits.`,
        });
      } catch (error: any) {
        console.error('Error in POST /api/billing/checkout:', error);
        res
          .status(500)
          .json({ error: error.message || 'Failed to process plan update.' });
      }
    }
  );

  // 8. Pro Developer API Endpoint (POST /api/v1/extract)
  app.post(
    '/api/v1/extract',
    resolveWorkspaceUser,
    async (req: AuthRequest, res) => {
      try {
        const dbUser = req.dbUser!;
        const rawUrl =
          typeof req.body?.url === 'string' ? req.body.url.trim() : '';
        if (!rawUrl) {
          return res.status(400).json({
            error: 'Missing required "url" string in request body.',
          });
        }

        // Validate URL & SSRF synchronously before creating job so API returns crisp 422 on bad URLs
        let resolved;
        try {
          resolved = await resolveAmazonUrl(rawUrl);
        } catch (err: any) {
          return res.status(422).json({
            error: err?.message || 'Invalid Amazon product URL.',
            code: err?.code || 'INVALID_URL',
          });
        }

        const { job } = await createExtractionJobAndChargeCredit({
          userId: dbUser.id,
          sourceUrl: rawUrl,
          creditsToCharge: 1,
        });

        await executeExtractionJob({
          jobId: job.id,
          userId: dbUser.id,
          sourceUrl: rawUrl,
          forceRefresh: Boolean(req.body?.forceRefresh),
        });

        const completedBundle = await getJobWithProductAndReviews(job.id);
        const failed = completedBundle?.job.status !== 'completed';
        res.status(failed ? 502 : 200).json({
          apiVersion: 'v1',
          jobId: job.id,
          status: completedBundle?.job.status,
          error: completedBundle?.job.errorMessage ?? undefined,
          cacheHit: completedBundle?.job.cacheHit,
          resolved,
          product: completedBundle?.product,
          reviewsCount: completedBundle?.reviews.length ?? 0,
          reviews: completedBundle?.reviews ?? [],
        });
      } catch (error: any) {
        console.error('Error in POST /api/v1/extract:', error);
        res
          .status(500)
          .json({ error: error.message || 'Pro API extraction failed.' });
      }
    }
  );

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*all', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`RevuPulse server running on http://localhost:${PORT}`);
  });
}

startServer();
