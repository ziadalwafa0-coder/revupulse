import React, { useState } from 'react';
import {
  ArrowUpLeft,
  Check,
  Code2,
  CreditCard,
  RefreshCw,
} from 'lucide-react';
import {
  CreditLedgerRecord,
  ExtractionJobRecord,
  SubscriptionRecord,
} from '../types.ts';

interface HistoryViewProps {
  jobs: ExtractionJobRecord[];
  onSelectJob: (jobId: number) => void;
  onForceRefreshUrl: (url: string) => void;
  liveReading: boolean;
}

export const ExtractionHistoryView: React.FC<HistoryViewProps> = ({
  jobs,
  onSelectJob,
  onForceRefreshUrl,
  liveReading,
}) => {
  return (
    <section dir="rtl" className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white">
            سجل عمليات السحب والذاكرة الذكية (PostgreSQL)
          </h2>
          <p className="text-sm text-slate-400">
            كل الريفيوهات اللي اتقرت أو اتضافت
          </p>
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/60 text-xs font-bold text-slate-400">
                <th className="py-3.5 px-4">رقم العملية</th>
                <th className="py-3.5 px-4">المنتج ورمز ASIN</th>
                <th className="py-3.5 px-4">متجر أمازون</th>
                <th className="py-3.5 px-4">الحالة</th>
                <th className="py-3.5 px-4 text-left">المراجعات المسحوبة</th>
                <th className="py-3.5 px-4 text-left">الرصيد</th>
                <th className="py-3.5 px-4 text-left">الإجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-sm">
              {jobs.map((job) => (
                <tr
                  key={job.id}
                  className="hover:bg-slate-800/40 transition-colors"
                >
                  <td className="py-3.5 px-4 font-mono text-xs text-slate-400 tabular-nums whitespace-nowrap">
                    #{job.id}
                  </td>
                  <td className="py-3.5 px-4 max-w-xs">
                    <div className="font-bold text-slate-100 truncate">
                      {job.product?.title || job.sourceUrl}
                    </div>
                    <div className="text-xs text-slate-400 font-mono tabular-nums truncate">
                      {job.resolvedAsin ? `ASIN ${job.resolvedAsin}` : 'غير صالح'}{' '}
                      · {job.cacheHit ? 'محفوظ عندنا' : job.providerUsed === 'import' ? 'استيراد' : job.providerUsed}
                    </div>
                  </td>
                  <td className="py-3.5 px-4 font-mono text-xs text-slate-300 whitespace-nowrap">
                    {job.resolvedMarketplace || '—'}
                  </td>
                  <td className="py-3.5 px-4 whitespace-nowrap">
                    {job.status === 'completed' ? (
                      <span className="text-xs font-bold text-emerald-400">
                        مكتملة بنجاح
                      </span>
                    ) : job.status === 'failed' ? (
                      <span
                        className="text-xs font-bold text-red-400"
                        title={job.errorMessage || ''}
                      >
                        فشلت (تم استرداد الرصيد)
                      </span>
                    ) : (
                      <span className="text-xs font-bold text-amber-400">
                        جاري السحب ({job.status})
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 text-left font-mono text-xs font-bold tabular-nums text-white">
                    {job.progressCurrent}
                  </td>
                  <td className="py-3.5 px-4 text-left font-mono text-xs tabular-nums">
                    {job.creditsRefunded ? (
                      <span className="text-emerald-400 font-bold">
                        0 (مسترد)
                      </span>
                    ) : (
                      <span className="text-slate-300">
                        -{job.creditsCharged} نقطة
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 px-4 text-left whitespace-nowrap">
                    <div className="inline-flex items-center gap-3">
                      {job.status === 'completed' && (
                        <button
                          type="button"
                          onClick={() => onSelectJob(job.id)}
                          className="inline-flex items-center gap-1 text-xs font-bold text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
                        >
                          <span>استكشاف المراجعات</span>
                          <ArrowUpLeft className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {liveReading && (
                        <button
                          type="button"
                          onClick={() => onForceRefreshUrl(job.sourceUrl)}
                          className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
                          title="قراءة صفحة المنتج من جديد"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          <span>تحديث</span>
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};

interface BillingAndApiViewProps {
  subscription: SubscriptionRecord | null;
  ledger: CreditLedgerRecord[];
  apiKeyPrefix: string;
  authToken: string | null;
  onPlanUpdated: () => void;
}

export const BillingAndApiView: React.FC<BillingAndApiViewProps> = ({
  subscription,
  ledger,
  apiKeyPrefix,
  authToken,
  onPlanUpdated,
}) => {
  const [upgradingPlan, setUpgradingPlan] = useState<string | null>(null);
  const [billingNotice, setBillingNotice] = useState<string | null>(null);
  const [apiTestUrl, setApiTestUrl] = useState(
    ''
  );
  const [apiResponse, setApiResponse] = useState<string | null>(null);
  const [apiLoading, setApiLoading] = useState(false);

  const handleSelectPlan = async (plan: 'starter' | 'pro' | 'scale') => {
    setUpgradingPlan(plan);
    setBillingNotice(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch('/api/billing/checkout', {
        method: 'POST',
        headers,
        body: JSON.stringify({ plan }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر تحديث باقة الاشتراك.');
      }
      setBillingNotice(data.message);
      onPlanUpdated();
    } catch (err: any) {
      setBillingNotice(err.message || 'فشل تحديث الاشتراك.');
    } finally {
      setUpgradingPlan(null);
    }
  };

  const handleRunProApi = async (e: React.FormEvent) => {
    e.preventDefault();
    setApiLoading(true);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch('/api/v1/extract', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: apiTestUrl }),
      });
      const data = await res.json();
      setApiResponse(JSON.stringify(data, null, 2));
      onPlanUpdated();
    } catch (err: any) {
      setApiResponse(JSON.stringify({ error: err.message }, null, 2));
    } finally {
      setApiLoading(false);
    }
  };

  const tiers = [
    {
      id: 'starter' as const,
      name: 'باقة المبتدئين (Starter)',
      audience: 'لباحثي منتجات أمازون والتجارة الإلكترونية',
      price: '$19',
      credits: '100 عملية سحب / شهرياً',
      features: [
        '100 عملية قراءة لريفيوهات أمازون',
        'تصدير مباشر بصيغ CSV و Excel (.xlsx) و JSON',
        'ذاكرة ذكية في PostgreSQL لمدة 24 ساعة',
        'استرداد تلقائي للنقاط عند فشل أي رابط',
      ],
    },
    {
      id: 'pro' as const,
      name: 'باقة المحترفين (Pro Intelligence)',
      audience: 'للبائعين على أمازون FBA ووكالات التسويق',
      price: '$49',
      credits: '500 عملية سحب / شهرياً',
      features: [
        '500 عملية قراءة لريفيوهات المنتج نفسه',
        'تحليل الذكاء الاصطناعي Gemini AI للمميزات والعيوب',
        'إمكانية تجاوز الكاش وإعادة السحب الحي في أي وقت',
        'وصول كامل لواجهة المطورين (POST /api/v1/extract)',
      ],
    },
    {
      id: 'scale' as const,
      name: 'باقة الشركات (Scale API)',
      audience: 'لأنظمة تحليل البيانات الضخمة والكتالوجات',
      price: '$149',
      credits: '2,500 عملية سحب / شهرياً',
      features: [
        '2,500 عملية قراءة لريفيوهات أمازون',
        'دعم كافة متاجر أمازون الإقليمية الـ 20 حول العالم',
        'تصدير دفعات كبيرة وربط Webhooks مخصص',
        'أولوية قصوى في سرعة السحب المتوازي',
      ],
    },
  ];

  return (
    <section dir="rtl" className="space-y-10">
      {/* Subscription Tiers */}
      <div className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-xl font-bold text-white">
              باقات الاشتراك وإدارة رصيد العمليات
            </h2>
            <p className="text-sm text-slate-400">
              مزامنة فورية مع جداول الاشتراكات وسجل الرصيد (subscriptions & credit_ledger) في PostgreSQL
            </p>
          </div>
          {subscription && (
            <div className="text-xs font-mono tabular-nums text-slate-400">
              معرف العميل: {subscription.stripeCustomerId} · الباقة النشطة:{' '}
              <strong className="text-amber-400 uppercase">
                {subscription.plan}
              </strong>
            </div>
          )}
        </div>

        {billingNotice && (
          <div className="p-4 rounded-xl bg-emerald-950/60 border border-emerald-800/70 text-xs font-bold text-emerald-300">
            {billingNotice}
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {tiers.map((tier) => {
            const isCurrent = subscription?.plan === tier.id;
            return (
              <div
                key={tier.id}
                className={`bg-slate-900 rounded-2xl p-6 border flex flex-col justify-between space-y-6 ${
                  isCurrent
                    ? 'border-amber-500/80'
                    : 'border-slate-800'
                }`}
              >
                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-medium text-slate-400">
                      {tier.audience}
                    </p>
                    <h3 className="text-lg font-bold text-white mt-0.5">
                      {tier.name}
                    </h3>
                  </div>

                  <div className="flex items-baseline gap-1 font-mono tabular-nums">
                    <span className="text-3xl font-extrabold text-white">
                      {tier.price}
                    </span>
                    <span className="text-xs text-slate-400">/ شهرياً</span>
                  </div>

                  <p className="text-xs font-bold text-amber-400 tabular-nums">
                    {tier.credits}
                  </p>

                  <ul className="space-y-2.5 text-xs text-slate-300 pt-2 border-t border-slate-800">
                    {tier.features.map((feat, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <button
                  type="button"
                  disabled={upgradingPlan !== null}
                  onClick={() => handleSelectPlan(tier.id)}
                  className={`w-full py-2.5 px-4 text-xs font-bold rounded-lg transition-colors cursor-pointer ${
                    isCurrent
                      ? 'bg-slate-800 text-slate-100 hover:bg-slate-700'
                      : 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                  }`}
                >
                  {upgradingPlan === tier.id
                    ? 'جاري مزامنة الاشتراك...'
                    : isCurrent
                      ? `شحن رصيد إضافي (${tier.name})`
                      : `الترقية إلى ${tier.name}`}
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Pro Developer API Console (POST /api/v1/extract) */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 md:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800 pb-4">
          <div className="flex items-center gap-2">
            <Code2 className="w-5 h-5 text-amber-400" />
            <div>
              <h3 className="text-base font-bold text-white">
                واجهة المطورين البرمجية REST API — POST /api/v1/extract
              </h3>
              <p className="text-xs text-slate-400">
                استخراج برمجي بصيغة JSON لكافة مراجعات المنتج باستخدام رابط أمازون فقط
              </p>
            </div>
          </div>
          <span className="text-xs font-mono text-slate-300 tabular-nums" dir="ltr">
            API Key: {apiKeyPrefix}••••••••
          </span>
        </div>

        <form
          onSubmit={handleRunProApi}
          className="flex flex-col sm:flex-row gap-3"
        >
          <input
            type="text"
            dir="ltr"
            aria-label="رابط منتج أمازون لتجربة API"
            value={apiTestUrl}
            onChange={(e) => setApiTestUrl(e.target.value)}
            className="flex-1 px-4 py-2.5 text-xs font-mono bg-slate-950 border border-slate-700 text-slate-100 rounded-lg focus:outline-none focus:border-amber-400 text-left"
          />
          <button
            type="submit"
            disabled={apiLoading}
            className="px-5 py-2.5 text-xs font-bold text-slate-950 bg-amber-500 rounded-lg hover:bg-amber-400 disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {apiLoading ? 'جاري تنفيذ POST /api/v1/extract...' : 'إرسال طلب API الآن'}
          </button>
        </form>

        {apiResponse && (
          <pre
            dir="ltr"
            className="p-4 rounded-xl bg-slate-950 border border-slate-800 text-emerald-300 text-xs font-mono overflow-x-auto max-h-72 text-left"
          >
            {apiResponse}
          </pre>
        )}
      </div>

      {/* PostgreSQL Credit Ledger Audit Trail */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl overflow-hidden">
        <div className="p-6 border-b border-slate-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CreditCard className="w-4 h-4 text-amber-400" />
            <h3 className="text-base font-bold text-white">
              سجل حركات الرصيد والاسترداد التلقائي (credit_ledger)
            </h3>
          </div>
          <span className="text-xs text-slate-400 font-mono tabular-nums">
            {ledger.length} عملية
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-slate-800 bg-slate-950/60 text-xs font-bold text-slate-400">
                <th className="py-3 px-4">رقم الحركة</th>
                <th className="py-3 px-4">البيان / السبب</th>
                <th className="py-3 px-4 text-left">التغيير</th>
                <th className="py-3 px-4 text-left">الرصيد بعد الحركة</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800 text-xs">
              {ledger.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-800/40">
                  <td className="py-3 px-4 font-mono text-slate-400 tabular-nums whitespace-nowrap">
                    #{entry.id}
                  </td>
                  <td className="py-3 px-4 text-slate-200">{entry.reason}</td>
                  <td
                    dir="ltr"
                    className={`py-3 px-4 text-left font-mono font-bold tabular-nums whitespace-nowrap ${
                      entry.delta > 0 ? 'text-emerald-400' : 'text-slate-300'
                    }`}
                  >
                    {entry.delta > 0 ? `+${entry.delta}` : entry.delta}
                  </td>
                  <td className="py-3 px-4 text-left font-mono text-white font-bold tabular-nums whitespace-nowrap">
                    {entry.balanceAfter}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
