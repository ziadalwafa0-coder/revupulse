import React, { useCallback, useEffect, useRef, useState } from 'react';
import { signInWithPopup, signOut, onAuthStateChanged, User } from 'firebase/auth';
import {
  AlertCircle,
  ArrowLeft,
  Loader2,
  LogIn,
  LogOut,
} from 'lucide-react';
import { auth, googleAuthProvider } from './lib/firebase.ts';
import {
  AiReviewSummary,
  CreditLedgerRecord,
  ExtractionJobRecord,
  JobBundle,
  SubscriptionRecord,
} from './types.ts';
import { ImportReviews } from './components/ImportReviews.tsx';
import { ReviewExplorer } from './components/ReviewExplorer.tsx';
import {
  BillingAndApiView,
  ExtractionHistoryView,
} from './components/HistoryAndBilling.tsx';

type ActiveSection = 'extractor' | 'explorer' | 'history' | 'billing';

export default function App() {
  const [activeSection, setActiveSection] = useState<ActiveSection>('extractor');
  const [urlInput, setUrlInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authToken, setAuthToken] = useState<string | null>(null);

  // Workspace Data from PostgreSQL
  const [subscription, setSubscription] = useState<SubscriptionRecord | null>(null);
  const [creditsRemaining, setCreditsRemaining] = useState<number>(500);
  const [ledger, setLedger] = useState<CreditLedgerRecord[]>([]);
  const [recentJobs, setRecentJobs] = useState<ExtractionJobRecord[]>([]);
  const [apiKeyPrefix, setApiKeyPrefix] = useState<string>('rvp_live_demo');

  // Active Job & Product Bundle
  const [activeJobBundle, setActiveJobBundle] = useState<JobBundle | null>(null);
  const [liveReading, setLiveReading] = useState(false);
  const [isExtracting, setIsExtracting] = useState(false);
  const [liveJob, setLiveJob] = useState<ExtractionJobRecord | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const fetchWorkspace = useCallback(
    async (tokenOverride?: string | null) => {
      try {
        const tokenToUse =
          tokenOverride !== undefined ? tokenOverride : authToken;
        const headers: Record<string, string> = {};
        if (tokenToUse) {
          headers.Authorization = `Bearer ${tokenToUse}`;
        }
        const res = await fetch('/api/workspace', { headers });
        if (!res.ok) return;
        const data = await res.json();
        setSubscription(data.subscription || null);
        setCreditsRemaining(data.subscription?.creditsRemaining ?? 500);
        setLiveReading(data.liveReading === true);
        setLedger(data.ledger || []);
        setRecentJobs(data.recentJobs || []);
        if (data.user?.apiKeyPrefix) {
          setApiKeyPrefix(data.user.apiKeyPrefix);
        }
        if (data.latestCompletedBundle && !activeJobBundle) {
          setActiveJobBundle(data.latestCompletedBundle);
        }
      } catch (err) {
        console.error('Failed to load workspace:', err);
      }
    },
    [authToken, activeJobBundle]
  );

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (usr) => {
      setFirebaseUser(usr);
      if (usr) {
        const token = await usr.getIdToken();
        setAuthToken(token);
        fetchWorkspace(token);
      } else {
        setAuthToken(null);
        fetchWorkspace(null);
      }
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }
    };
  }, []);

  const handleGoogleSignIn = async () => {
    try {
      const cred = await signInWithPopup(auth, googleAuthProvider);
      const token = await cred.user.getIdToken();
      setAuthToken(token);
      await fetchWorkspace(token);
    } catch (err) {
      console.warn('Google sign-in popup closed or cancelled:', err);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAuthToken(null);
    await fetchWorkspace(null);
  };

  const pollJobUntilDone = useCallback(
    (jobId: number) => {
      if (pollTimerRef.current) {
        window.clearInterval(pollTimerRef.current);
      }

      const checkStatus = async () => {
        try {
          const headers: Record<string, string> = {};
          if (authToken) {
            headers.Authorization = `Bearer ${authToken}`;
          }
          const res = await fetch(`/api/jobs/${jobId}`, { headers });
          if (!res.ok) return;
          const data: JobBundle = await res.json();
          setLiveJob(data.job);
          if (typeof data.creditsRemaining === 'number') {
            setCreditsRemaining(data.creditsRemaining);
          }

          if (data.job.status === 'completed') {
            if (pollTimerRef.current) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setIsExtracting(false);
            setActiveJobBundle(data);
            setActiveSection('explorer');
            fetchWorkspace();
          } else if (data.job.status === 'failed') {
            if (pollTimerRef.current) {
              window.clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            setIsExtracting(false);
            fetchWorkspace();
          }
        } catch (err) {
          console.error('Error polling job:', err);
        }
      };

      checkStatus();
      pollTimerRef.current = window.setInterval(checkStatus, 350);
    },
    [authToken, fetchWorkspace]
  );

  const startExtraction = async (targetUrl: string, forceRefresh = false) => {
    const trimmed = targetUrl.trim();
    setInputError(null);

    if (!trimmed) {
      setInputError('الصق رابط المنتج على أمازون الأول.');
      return;
    }

    setIsExtracting(true);
    setLiveJob(null);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }

      const res = await fetch('/api/extract', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: trimmed, forceRefresh }),
      });

      const data = await res.json();
      if (!res.ok) {
        setIsExtracting(false);
        setInputError(data.error || 'تعذر بدء عملية سحب المراجعات.');
        return;
      }

      if (typeof data.creditsRemaining === 'number') {
        setCreditsRemaining(data.creditsRemaining);
      }

      pollJobUntilDone(data.jobId);
    } catch (err: any) {
      setIsExtracting(false);
      setInputError(err.message || 'حدث خطأ في الاتصال بالخادم.');
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    startExtraction(urlInput, false);
  };

  const handleOpenHistoricalJob = async (jobId: number) => {
    try {
      const headers: Record<string, string> = {};
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch(`/api/jobs/${jobId}`, { headers });
      if (!res.ok) return;
      const data: JobBundle = await res.json();
      setActiveJobBundle(data);
      setActiveSection('explorer');
      fetchWorkspace();
    } catch (err) {
      console.error('Failed to open job:', err);
    }
  };

  const handleAiSummaryUpdated = (summary: AiReviewSummary) => {
    if (!activeJobBundle || !activeJobBundle.product) return;
    setActiveJobBundle({
      ...activeJobBundle,
      product: {
        ...activeJobBundle.product,
        aiSummary: summary,
      },
    });
  };

  return (
    <div dir="rtl" className="min-h-screen flex flex-col bg-slate-950 text-slate-100">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="flex flex-wrap md:flex-nowrap items-center justify-between gap-x-4 gap-y-2 md:gap-8 px-4 md:px-10 py-3 md:py-4 bg-slate-900/95 backdrop-blur border-b border-slate-800 sticky top-0 z-30">
        {/* Zone 1: Single Text Element Wordmark */}
        <a
          href="#extractor"
          onClick={(e) => {
            e.preventDefault();
            setActiveSection('extractor');
          }}
          className="text-lg font-extrabold tracking-tight text-white whitespace-nowrap shrink-0 font-display"
        >
          RevuPulse · ريفو بالس
        </a>

        {/* Zone 2: 4 Concise Single-Line Text Nav Links */}
        <nav
          aria-label="القائمة الرئيسية"
          className="order-last md:order-none w-full md:w-auto flex items-center gap-6 text-sm font-medium text-slate-400 overflow-x-auto"
        >
          <a
            href="#extractor"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('extractor');
            }}
            className={`transition-colors whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'extractor'
                ? 'text-white font-bold underline decoration-amber-400 decoration-2 underline-offset-8'
                : 'hover:text-slate-100'
            }`}
          >
            سحب المراجعات
          </a>
          <a
            href="#explorer"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('explorer');
            }}
            className={`transition-colors whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'explorer'
                ? 'text-white font-bold underline decoration-amber-400 decoration-2 underline-offset-8'
                : 'hover:text-slate-100'
            }`}
          >
            مستكشف المراجعات
          </a>
          <a
            href="#history"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('history');
            }}
            className={`transition-colors whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'history'
                ? 'text-white font-bold underline decoration-amber-400 decoration-2 underline-offset-8'
                : 'hover:text-slate-100'
            }`}
          >
            سجل العمليات
          </a>
          <a
            href="#billing"
            onClick={(e) => {
              e.preventDefault();
              setActiveSection('billing');
            }}
            className={`transition-colors whitespace-nowrap shrink-0 py-1 ${
              activeSection === 'billing'
                ? 'text-white font-bold underline decoration-amber-400 decoration-2 underline-offset-8'
                : 'hover:text-slate-100'
            }`}
          >
            الاشتراكات و API
          </a>
        </nav>

        {/* Zone 3: 1 Primary Action */}
        <div className="flex items-center shrink-0">
          {firebaseUser ? (
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-slate-200 bg-slate-800 border border-slate-700 rounded-lg hover:bg-slate-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>تسجيل الخروج ({firebaseUser.email?.split('@')[0]})</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleGoogleSignIn}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-slate-950 bg-amber-500 rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>دخول بحساب Google</span>
            </button>
          )}
        </div>
      </header>

      {/* Workspace Sub-Toolbar (Credits & Plan Meter) */}
      <div className="bg-slate-900/60 border-b border-slate-800/80 px-6 md:px-10 py-2.5">
        <div className="max-w-6xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
          <div className="flex items-center gap-2">
            <span>القراءة المباشرة من أمازون: {liveReading ? 'شغالة' : 'مقفولة'}</span>
            <span aria-hidden="true">·</span>
            <span>أي معلومة مش مكتوبة في الريفيو بتفضل فاضية</span>
          </div>

          <div className="flex items-center gap-3 tabular-nums">
            <span>
              الباقة:{' '}
              <strong className="text-white uppercase font-mono">
                {subscription?.plan || 'PRO'}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              الرصيد المتبقي:{' '}
              <strong className="text-amber-400 font-bold font-mono">
                {creditsRemaining}
              </strong>{' '}
              / <span className="font-mono text-slate-300">{subscription?.creditsMonthlyQuota || 500}</span>
            </span>
          </div>
        </div>
      </div>

      {/* Main Content Container */}
      <main className="flex-1 w-full max-w-6xl mx-auto px-6 md:px-10 py-10 space-y-12">
        {activeSection === 'extractor' && (
          <>
            {/* Zero-Friction URL-Only Hero Section */}
            <section className="bg-slate-900 border border-slate-800 rounded-2xl p-8 md:p-12 space-y-8">
              <div className="max-w-3xl space-y-3">
                <p className="text-xs font-bold text-amber-400 tracking-wide">
                  ريفيوهات المشترين زي ما كتبوها
                </p>
                <h1
                  className="text-3xl md:text-4xl font-extrabold text-white tracking-tight leading-snug"
                  style={{ textWrap: 'balance' }}
                >
                  هات ريفيوهات منتجك، واكتب السكريبت من كلام الناس.
                </h1>
                <p className="text-base text-slate-300 leading-relaxed">
                  {liveReading
                    ? 'الصق رابط المنتج، وهنقرا الريفيوهات المكتوبة في صفحته. لو أمازون رفض هنقولك.'
                    : 'القراءة المباشرة مقفولة. الرابط هنا بيفتح الريفيوهات المحفوظة، وعشان تضيف جديد استخدم الاستيراد تحت.'}
                </p>
              </div>

              {/* Single Prominent URL Input Form */}
              <form onSubmit={handleFormSubmit} className="space-y-3">
                <label htmlFor="amazon-url-input" className="sr-only">
                  رابط منتج أمازون
                </label>
                <div className="flex flex-col sm:flex-row gap-3">
                  <input
                    id="amazon-url-input"
                    type="text"
                    dir="ltr"
                    value={urlInput}
                    onChange={(e) => {
                      setUrlInput(e.target.value);
                      if (inputError) setInputError(null);
                    }}
                    placeholder="https://www.amazon.com/dp/..."
                    className="flex-1 px-5 py-4 text-base bg-slate-950 border border-slate-700 rounded-xl text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400 focus:bg-slate-950 transition-colors font-mono text-left"
                  />
                  <button
                    type="submit"
                    disabled={isExtracting}
                    className="inline-flex items-center justify-center gap-2 px-7 py-4 text-sm font-bold text-slate-950 bg-amber-500 rounded-xl hover:bg-amber-400 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {isExtracting ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin text-slate-950" />
                        <span>جاري القراءة...</span>
                      </>
                    ) : (
                      <>
                        <span>{liveReading ? 'اقرا الريفيوهات' : 'افتح المحفوظ'}</span>
                        <ArrowLeft className="w-4 h-4" />
                      </>
                    )}
                  </button>
                </div>

                {inputError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 text-xs font-medium text-red-300 bg-red-950/60 border border-red-800/70 rounded-lg px-4 py-2.5"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{inputError}</span>
                  </div>
                )}
              </form>

              {/* Live Async Extraction Job Progress Card */}
              {(isExtracting || (liveJob && liveJob.status === 'failed')) && (
                <div
                  data-testid="live-job-progress"
                  className="bg-slate-950/80 border border-slate-800 rounded-xl p-6 space-y-4"
                >
                  {liveJob?.status === 'failed' ? (
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-4">
                        <div className="flex items-center gap-2 text-red-400 font-bold text-sm">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>العملية #{liveJob.id} ماكملتش</span>
                        </div>
                        <span className="text-xs font-bold text-emerald-400">
                          النقطة رجعت لرصيدك
                        </span>
                      </div>
                      <p className="text-sm text-slate-300" dir="auto">
                        {liveJob.errorMessage}
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-center gap-2 font-bold text-slate-100">
                          <Loader2 className="w-4 h-4 animate-spin text-amber-400" />
                          <span>
                            {liveJob?.status === 'resolving'
                              ? `جاري تحليل رمز المنتج ${liveJob.resolvedAsin || ''} على متجر ${liveJob.resolvedMarketplace || 'أمازون'}...`
                              : liveJob?.status === 'fetching'
                                ? 'جاري قراءة صفحة المنتج...'
                                : 'بنبدأ...'}
                          </span>
                        </div>
                        <span className="font-mono tabular-nums font-bold text-amber-300">
                          {liveJob && liveJob.progressTotal > 0
                            ? `${liveJob.progressCurrent} ريفيو`
                            : ''}
                        </span>
                      </div>

                      <div className="w-full h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-amber-400 transition-transform duration-200 origin-right"
                          style={{
                            width:
                              liveJob && liveJob.progressTotal > 0
                                ? `${Math.min(
                                    100,
                                    Math.round(
                                      (liveJob.progressCurrent /
                                        liveJob.progressTotal) *
                                        100
                                    )
                                  )}%`
                                : '30%',
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            <ImportReviews authToken={authToken} onImported={handleOpenHistoricalJob} />

            {/* Preview of Latest Extracted Product right below hero */}
            {activeJobBundle && activeJobBundle.product && (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold text-white">
                    آخر منتج ({activeJobBundle.reviews.length} ريفيو)
                  </h2>
                  <button
                    type="button"
                    onClick={() => setActiveSection('explorer')}
                    className="text-xs font-bold text-amber-400 hover:underline cursor-pointer"
                  >
                    فتح مستكشف المراجعات بشاشة كاملة ←
                  </button>
                </div>
                <ReviewExplorer
                  bundle={activeJobBundle}
                  onForceRefresh={(url) => {
                    setUrlInput(url);
                    startExtraction(url, true);
                  }}
                  onSummaryUpdated={handleAiSummaryUpdated}
                  authToken={authToken}
                  liveReading={liveReading}
                />
              </div>
            )}
          </>
        )}

        {activeSection === 'explorer' && (
          <>
            {activeJobBundle && activeJobBundle.product ? (
              <ReviewExplorer
                bundle={activeJobBundle}
                onForceRefresh={(url) => {
                  setUrlInput(url);
                  setActiveSection('extractor');
                  startExtraction(url, true);
                }}
                onSummaryUpdated={handleAiSummaryUpdated}
                authToken={authToken}
                liveReading={liveReading}
              />
            ) : (
              <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center space-y-4">
                <p className="text-base font-bold text-white">
                  لم يتم اختيار منتج حتى الآن
                </p>
                <p className="text-sm text-slate-400">
                  ضيف ريفيوهات منتج من الشاشة الأولى.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveSection('extractor')}
                  className="px-4 py-2 text-xs font-bold text-slate-950 bg-amber-500 hover:bg-amber-400 rounded-lg cursor-pointer"
                >
                  الانتقال إلى شاشة سحب المراجعات
                </button>
              </div>
            )}
          </>
        )}

        {activeSection === 'history' && (
          <ExtractionHistoryView
            jobs={recentJobs}
            liveReading={liveReading}
            onSelectJob={handleOpenHistoricalJob}
            onForceRefreshUrl={(url) => {
              setUrlInput(url);
              setActiveSection('extractor');
              startExtraction(url, true);
            }}
          />
        )}

        {activeSection === 'billing' && (
          <BillingAndApiView
            subscription={subscription}
            ledger={ledger}
            apiKeyPrefix={apiKeyPrefix}
            authToken={authToken}
            onPlanUpdated={() => fetchWorkspace()}
          />
        )}
      </main>

      {/* Clean Quiet Footer */}
      <footer className="border-t border-slate-800 bg-slate-900 px-6 md:px-10 py-6 mt-12">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-400">
          <div>
            RevuPulse (ريفو بالس) — ريفيوهات أمازون للسكريبتات
          </div>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setActiveSection('extractor')}
              className="hover:text-white cursor-pointer"
            >
              سحب المراجعات
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('history')}
              className="hover:text-white cursor-pointer"
            >
              سجل العمليات
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('billing')}
              className="hover:text-white cursor-pointer"
            >
              الاشتراكات وواجهة API
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
