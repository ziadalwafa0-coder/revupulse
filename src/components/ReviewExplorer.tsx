import React, { useMemo, useState } from 'react';
import {
  Download,
  ExternalLink,
  RefreshCw,
  Search,
  Sparkles,
  Star,
  ThumbsUp,
} from 'lucide-react';
import { AiReviewSummary, JobBundle, ReviewRecord } from '../types.ts';
import { ProductImage } from './ProductImage.tsx';
import {
  formatReviewsToCsv,
  formatReviewsToExcelXml,
  formatReviewsToJson,
} from '../utils/exportFormatters.ts';
import { formatReviewsForScripts } from '../services/scriptExport.ts';

interface ReviewExplorerProps {
  bundle: JobBundle;
  onForceRefresh: (canonicalUrl: string) => void;
  onSummaryUpdated: (summary: AiReviewSummary) => void;
  authToken: string | null;
  liveReading: boolean;
}

const ORIGINS = { live: 'قراءة مباشرة', html: 'صفحة محفوظة', paste: 'نص منسوخ', csv: 'ملف جدول', json: 'ملف JSON' } as const;

/** Reviews that do not state the sorted fact go last, whichever way the list is sorted. */
const missingLast = <T,>(a: T | null, b: T | null, compare: (x: T, y: T) => number) =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : compare(a, b);

export const ReviewExplorer: React.FC<ReviewExplorerProps> = ({
  bundle,
  onForceRefresh,
  onSummaryUpdated,
  authToken,
  liveReading,
}) => {
  const { job, product, reviews } = bundle;
  const [activeTab, setActiveTab] = useState<'reviews' | 'ai'>('reviews');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStar, setSelectedStar] = useState<number | null>(null);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [hasMediaOnly, setHasMediaOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'helpful' | 'newest' | 'highest' | 'lowest'>('helpful');
  const [generatingAi, setGeneratingAi] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [exportFeedback, setExportFeedback] = useState<string | null>(null);

  const filteredReviews = useMemo(() => {
    let list = [...reviews];

    if (selectedStar !== null) {
      list = list.filter((r) => r.rating === selectedStar);
    }
    if (verifiedOnly) {
      list = list.filter((r) => r.verifiedPurchase);
    }
    if (hasMediaOnly) {
      list = list.filter((r) => Array.isArray(r.mediaUrls) && r.mediaUrls.length > 0);
    }
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (r) =>
          r.title?.toLowerCase().includes(q) ||
          r.body.toLowerCase().includes(q) ||
          r.reviewerName?.toLowerCase().includes(q) ||
          (r.variant && r.variant.toLowerCase().includes(q))
      );
    }

    list.sort((a, b) => {
      if (sortBy === 'helpful') return missingLast(a.helpfulVotes, b.helpfulVotes, (x, y) => y - x);
      if (sortBy === 'newest') return missingLast(a.reviewDate, b.reviewDate, (x, y) => y.localeCompare(x));
      if (sortBy === 'highest') return missingLast(a.rating, b.rating, (x, y) => y - x);
      return missingLast(a.rating, b.rating, (x, y) => x - y);
    });

    return list;
  }, [reviews, selectedStar, verifiedOnly, hasMediaOnly, searchQuery, sortBy]);

  if (!product) {
    return null;
  }

  const triggerDownload = (format: 'csv' | 'xlsx' | 'json' | 'scripts') => {
    const fileBase = `${format === 'scripts' ? 'script' : 'amazon'}-reviews-${product.asin}-${product.marketplace}`;
    let content = '';
    let mime = 'text/csv;charset=utf-8';
    let ext = 'csv';

    if (format === 'csv') {
      content = formatReviewsToCsv(product, filteredReviews);
      mime = 'text/csv;charset=utf-8';
      ext = 'csv';
    } else if (format === 'xlsx') {
      content = formatReviewsToExcelXml(product, filteredReviews);
      mime = 'application/vnd.ms-excel;charset=utf-8';
      ext = 'xls';
    } else if (format === 'scripts') {
      content = formatReviewsForScripts(product, filteredReviews);
      mime = 'application/json;charset=utf-8';
      ext = 'json';
    } else {
      content = formatReviewsToJson(product, filteredReviews);
      mime = 'application/json;charset=utf-8';
      ext = 'json';
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${fileBase}.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);

    setExportFeedback(
      `تم تحميل ${filteredReviews.length} مراجعة بصيغة ${ext.toUpperCase()}`
    );
    setTimeout(() => setExportFeedback(null), 3500);
  };

  const handleGenerateAiSummary = async () => {
    setGeneratingAi(true);
    setAiError(null);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (authToken) {
        headers.Authorization = `Bearer ${authToken}`;
      }
      const res = await fetch(`/api/jobs/${job.id}/ai-summary`, {
        method: 'POST',
        headers,
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'تعذر توليد ملخص الذكاء الاصطناعي.');
      }
      if (data.summary) {
        onSummaryUpdated(data.summary);
      }
    } catch (err: any) {
      setAiError(err.message || 'حدث خطأ أثناء توليد ملخص الذكاء الاصطناعي.');
    } finally {
      setGeneratingAi(false);
    }
  };

  const breakdownRows = [
    { star: 5, pct: product.ratingBreakdown?.fiveStar ?? null },
    { star: 4, pct: product.ratingBreakdown?.fourStar ?? null },
    { star: 3, pct: product.ratingBreakdown?.threeStar ?? null },
    { star: 2, pct: product.ratingBreakdown?.twoStar ?? null },
    { star: 1, pct: product.ratingBreakdown?.oneStar ?? null },
  ];

  const renderStars = (rating: number) => (
    <div className="flex items-center gap-0.5" aria-label={`${rating} من 5 نجوم`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={`w-3.5 h-3.5 ${
            n <= rating
              ? 'fill-amber-400 text-amber-400'
              : 'fill-slate-700 text-slate-700'
          }`}
        />
      ))}
    </div>
  );

  const translateSentimentLabel = (label: string | null) => {
    if (!label) return 'مفيش نجوم مكتوبة نحسب منها';
    if (label === 'Very Positive') return 'إيجابي جداً';
    if (label === 'Mostly Positive' || label === 'Positive') return 'إيجابي';
    if (label === 'Mixed') return 'متباين / مختلط';
    if (label === 'Critical') return 'نقدي';
    return label;
  };

  return (
    <section dir="rtl" className="space-y-8">
      {/* Product Summary Surface */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 md:p-8">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Right 8 cols in RTL: Product Metadata */}
          <div className="lg:col-span-8 flex flex-col sm:flex-row gap-6 items-start">
            <ProductImage
              src={product.imageUrl ?? ''}
              alt={product.title ?? product.asin}
              className="w-28 h-28 sm:w-32 sm:h-32 shrink-0"
            />
            <div className="space-y-3 min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 tabular-nums">
                <span className="font-bold text-slate-200 font-mono">
                  ASIN {product.asin}
                </span>
                <span aria-hidden="true">·</span>
                <span className="font-mono">{product.marketplace}</span>
                <span aria-hidden="true">·</span>
                {product.brand && (
                  <>
                    <span>العلامة التجارية: {product.brand}</span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                {product.price && (
                  <>
                    <span className="font-bold text-amber-400 font-mono" dir="ltr">
                      {product.price}
                    </span>
                    <span aria-hidden="true">·</span>
                  </>
                )}
                <span>
                  {job.cacheHit
                    ? 'ريفيوهات محفوظة عندنا'
                    : job.providerUsed === 'import'
                      ? 'ريفيوهات ضفتها بنفسك'
                      : 'قراءة مباشرة من صفحة المنتج'}
                </span>
              </div>

              <h2 className="text-xl md:text-2xl font-bold text-white leading-snug">
                {product.title ?? `منتج ${product.asin}`}
              </h2>

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <div className="flex items-center gap-2">
                  {product.averageRating !== null && (
                    <>
                      {renderStars(Math.round(Number(product.averageRating)))}
                      <span className="text-sm font-bold text-white font-mono tabular-nums">
                        {Number(product.averageRating).toFixed(1)}
                      </span>
                    </>
                  )}
                  <span className="text-xs font-semibold text-amber-400 tabular-nums">
                    ({reviews.length} ريفيو)
                  </span>
                </div>

                <a
                  href={product.canonicalUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-300 hover:text-white underline underline-offset-4 whitespace-nowrap shrink-0"
                >
                  <span>عرض المنتج في {product.marketplace}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>

                {liveReading && (
                  <button
                    type="button"
                    onClick={() => onForceRefresh(product.canonicalUrl)}
                    className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-400 hover:text-amber-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>قراءة الصفحة من جديد</span>
                  </button>
                )}
              </div>

              {job.notes?.length > 0 && (
                <ul className="text-xs text-slate-400 space-y-1">
                  {job.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Left 4 cols in RTL: 5★ to 1★ Distribution Bars */}
          <div className="lg:col-span-4 w-full border-t lg:border-t-0 lg:border-r border-slate-800 pt-6 lg:pt-0 lg:pr-8">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-bold text-slate-300">
                {product.ratingBreakdown ? 'توزيع التقييمات في أمازون' : 'توزيع التقييمات مش متوفر'}
              </span>
              {selectedStar !== null && (
                <button
                  type="button"
                  onClick={() => setSelectedStar(null)}
                  className="text-xs text-amber-400 hover:underline font-bold cursor-pointer"
                >
                  إلغاء فلتر {selectedStar}★
                </button>
              )}
            </div>
            <div className="space-y-2">
              {breakdownRows.map((row) => {
                const isSelected = selectedStar === row.star;
                return (
                  <button
                    key={row.star}
                    type="button"
                    onClick={() =>
                      setSelectedStar(isSelected ? null : row.star)
                    }
                    className={`w-full flex items-center gap-3 text-xs py-1 px-1.5 rounded-lg transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-amber-500/15 text-amber-300 font-bold'
                        : 'hover:bg-slate-800/60 text-slate-300'
                    }`}
                  >
                    <span className="w-10 text-right font-mono tabular-nums shrink-0">
                      {row.star} ★
                    </span>
                    <div className="flex-1 h-2 bg-slate-800 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-amber-400 rounded-full transition-transform duration-200 origin-right"
                        style={{ width: `${row.pct ?? 0}%` }}
                      />
                    </div>
                    <span className="w-9 text-left font-mono tabular-nums shrink-0">
                      {row.pct === null ? '—' : `${row.pct}%`}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Sub-Navigation & One-Click Export Bar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
        <div className="flex items-center gap-1 p-1 bg-slate-900 border border-slate-800 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => setActiveTab('reviews')}
            className={`px-4 py-2 text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'reviews'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            مستكشف المراجعات ({filteredReviews.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ai')}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'ai'
                ? 'bg-slate-800 text-white shadow-xs'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            <span>ملخص كلام المشترين</span>
          </button>
        </div>

        {/* One-Click Exports: CSV, Excel (.xlsx), JSON */}
        <div className="flex flex-wrap items-center gap-2">
          {exportFeedback && (
            <span className="text-xs font-bold text-emerald-400 ml-2">
              {exportFeedback}
            </span>
          )}
          <button
            type="button"
            onClick={() => triggerDownload('scripts')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-950 bg-amber-500 rounded-lg hover:bg-amber-400 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>ملف السكريبت</span>
          </button>
          <button
            type="button"
            onClick={() => triggerDownload('csv')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-200 bg-slate-900 border border-slate-700 rounded-lg hover:bg-slate-800 hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>تصدير CSV</span>
          </button>
          <button
            type="button"
            onClick={() => triggerDownload('xlsx')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-200 bg-slate-900 border border-slate-700 rounded-lg hover:bg-slate-800 hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>تصدير Excel (.xlsx)</span>
          </button>
          <button
            type="button"
            onClick={() => triggerDownload('json')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold text-slate-200 bg-slate-900 border border-slate-700 rounded-lg hover:bg-slate-800 hover:border-slate-600 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>تصدير JSON</span>
          </button>
        </div>
      </div>

      {activeTab === 'reviews' ? (
        <div className="space-y-6">
          {/* Explorer Filter & Sort Toolbar */}
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-4">
            {/* Keyword Search */}
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="ابحث في المراجعات بالكلمة المفتاحية أو العنوان أو الطراز"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="ابحث في المراجعات بالكلمة المفتاحية أو اسم المراجع أو الطراز..."
                className="w-full pr-9 pl-4 py-2 text-sm bg-slate-950 border border-slate-700 text-slate-100 placeholder:text-slate-500 rounded-lg focus:outline-none focus:border-amber-400 transition-colors"
              />
            </div>

            {/* Interactive Segmented Filters */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-950 border border-slate-800 rounded-lg">
                <button
                  type="button"
                  onClick={() => setSelectedStar(null)}
                  className={`px-2.5 py-1 text-xs font-bold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    selectedStar === null
                      ? 'bg-amber-500 text-slate-950 shadow-2xs'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  الكل
                </button>
                {[5, 4, 3, 2, 1].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() =>
                      setSelectedStar(selectedStar === star ? null : star)
                    }
                    className={`px-2.5 py-1 text-xs font-mono tabular-nums font-bold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      selectedStar === star
                        ? 'bg-amber-500 text-slate-950 shadow-2xs'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {star}★
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setVerifiedOnly(!verifiedOnly)}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  verifiedOnly
                    ? 'bg-amber-500 text-slate-950 border-amber-500'
                    : 'bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800'
                }`}
              >
                شراء مؤكد
              </button>

              <button
                type="button"
                onClick={() => setHasMediaOnly(!hasMediaOnly)}
                className={`px-3 py-1.5 text-xs font-bold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  hasMediaOnly
                    ? 'bg-amber-500 text-slate-950 border-amber-500'
                    : 'bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800'
                }`}
              >
                يحتوي على صور/فيديو
              </button>

              <select
                aria-label="ترتيب المراجعات"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as any)}
                className="px-3 py-1.5 text-xs font-bold bg-slate-950 border border-slate-700 rounded-lg text-slate-200 focus:outline-none focus:border-amber-400 cursor-pointer"
              >
                <option value="helpful">الترتيب: الأكثر إفادة</option>
                <option value="newest">الترتيب: الأحدث أولاً</option>
                <option value="highest">الترتيب: الأعلى تقييماً</option>
                <option value="lowest">الترتيب: الأقل تقييماً</option>
              </select>
            </div>
          </div>

          {/* Reviews List */}
          {filteredReviews.length === 0 ? (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl p-12 text-center space-y-3">
              <p className="text-base font-bold text-white">
                لا توجد مراجعات تطابق الفلاتر الحالية
              </p>
              <p className="text-sm text-slate-400 max-w-md mx-auto">
                جرّب إلغاء فلتر النجوم أو كلمة البحث لعرض جميع المراجعات المستخرجة ({reviews.length} مراجعة).
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedStar(null);
                  setVerifiedOnly(false);
                  setHasMediaOnly(false);
                }}
                className="px-4 py-2 text-xs font-bold text-slate-950 bg-amber-500 rounded-lg hover:bg-amber-400 transition-colors cursor-pointer"
              >
                إعادة ضبط جميع الفلاتر
              </button>
            </div>
          ) : (
            <div className="bg-slate-900 border border-slate-800 rounded-2xl divide-y divide-slate-800">
              {filteredReviews.map((review: ReviewRecord) => (
                <article key={review.reviewId} className="p-6 space-y-3">
                  {/* Unboxed Metadata Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                      {review.rating === null ? <span>النجوم مش مكتوبة</span> : renderStars(review.rating)}
                      {review.reviewerName && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-bold text-slate-200">{review.reviewerName}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      {review.reviewDate ? (
                        <span className="font-mono tabular-nums">{review.reviewDate}</span>
                      ) : (
                        <span>التاريخ مش مكتوب</span>
                      )}
                      {review.country && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{review.country}</span>
                        </>
                      )}
                      {review.verifiedPurchase && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-bold text-emerald-400">
                            شراء مؤكد
                          </span>
                        </>
                      )}
                      {review.vineVoice && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-bold text-amber-400">
                            عضو Vine
                          </span>
                        </>
                      )}
                      {review.variant && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{review.variant}</span>
                        </>
                      )}
                    </div>

                    {review.helpfulVotes !== null && (
                      <div className="flex items-center gap-1.5 text-xs text-slate-400 tabular-nums">
                        <ThumbsUp className="w-3.5 h-3.5 text-slate-500" />
                        <span>
                          <strong className="font-mono text-slate-200">{review.helpfulVotes}</strong> مفيدة
                        </span>
                      </div>
                    )}
                  </div>

                  {review.title && (
                    <h3 dir="auto" className="text-base font-bold text-white">
                      {review.title}
                    </h3>
                  )}

                  <p dir="auto" className="text-sm text-slate-300 leading-relaxed max-w-4xl whitespace-pre-line">
                    {review.body}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span>المصدر: {ORIGINS[review.origin]}</span>
                    {review.textKind === 'excerpt' && <span>· جزء من الريفيو مش كله</span>}
                    {review.sourceUrl && (
                      <a href={review.sourceUrl} target="_blank" rel="noreferrer" className="underline underline-offset-4 hover:text-slate-300">
                        الريفيو على أمازون
                      </a>
                    )}
                  </div>

                  {Array.isArray(review.mediaUrls) &&
                    review.mediaUrls.length > 0 && (
                      <div className="flex items-center gap-3 pt-2">
                        {review.mediaUrls.map((url, idx) => (
                          <ProductImage
                            key={`${review.reviewId}_img_${idx}`}
                            src={url}
                            alt="صورة من ريفيو العميل"
                            className="w-16 h-16"
                          />
                        ))}
                      </div>
                    )}
                </article>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* AI Review Intelligence Tab */
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 md:p-8 space-y-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-6">
            <div>
              <h3 className="text-lg font-bold text-white">
                اللي المشترين قالوه
              </h3>
              <p className="text-sm text-slate-400">
                من {reviews.length} ريفيو محفوظ. كل نقطة معاها جملة منقولة بالنص.
              </p>
            </div>
            <button
              type="button"
              disabled={generatingAi}
              onClick={handleGenerateAiSummary}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold text-slate-950 bg-amber-500 rounded-lg hover:bg-amber-400 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-slate-950" />
              <span>
                {generatingAi
                  ? 'جاري التحليل بواسطة Gemini AI...'
                  : 'إعادة توليد تحليل الذكاء الاصطناعي'}
              </span>
            </button>
          </div>

          {aiError && (
            <div className="p-4 rounded-xl bg-red-950/60 border border-red-800/70 text-xs text-red-300">
              {aiError}
            </div>
          )}

          {product.aiSummary ? (
            <div className="space-y-8">
              <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center border-b border-slate-800 pb-8">
                <div className="md:col-span-3 space-y-1 border-b md:border-b-0 md:border-l border-slate-800 pb-4 md:pb-0 md:pl-6">
                  <span className="text-xs font-bold text-slate-400">
                    مؤشر رضا المشترين
                  </span>
                  <div className="text-3xl font-extrabold text-white font-mono tabular-nums">
                    {product.aiSummary.sentimentScore ?? '—'}
                    <span className="text-base font-normal text-slate-500">
                      /100
                    </span>
                  </div>
                  <p className="text-xs font-bold text-emerald-400">
                    {translateSentimentLabel(product.aiSummary.sentimentLabel)}
                  </p>
                </div>

                <div className="md:col-span-9 space-y-2">
                  <span className="text-xs font-bold text-slate-300">
                    الملخص التنفيذي للمراجعات
                  </span>
                  <p className="text-sm text-slate-300 leading-relaxed">
                    {product.aiSummary.executiveSummary}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                <div className="space-y-3">
                  <h4 className="text-sm font-bold text-emerald-400 border-b border-slate-800 pb-2">
                    أبرز المميزات والإيجابيات الموثقة
                  </h4>
                  <ul className="space-y-2.5 text-sm text-slate-300">
                    {product.aiSummary.topPros.map((pro, idx) => (
                      <li key={idx} className="leading-snug">
                        <span className="font-mono text-xs text-emerald-400 ml-1.5">
                          +
                        </span>
                        {pro}
                      </li>
                    ))}
                    {product.aiSummary.topPros.length === 0 && (
                      <li className="text-slate-500">مفيش حاجة واضحة في الريفيوهات دي.</li>
                    )}
                  </ul>
                </div>

                <div className="space-y-3">
                  <h4 className="text-sm font-bold text-amber-400 border-b border-slate-800 pb-2">
                    أبرز العيوب والملاحظات
                  </h4>
                  <ul className="space-y-2.5 text-sm text-slate-300">
                    {product.aiSummary.topCons.map((con, idx) => (
                      <li key={idx} className="leading-snug">
                        <span className="font-mono text-xs text-amber-400 ml-1.5">
                          −
                        </span>
                        {con}
                      </li>
                    ))}
                    {product.aiSummary.topCons.length === 0 && (
                      <li className="text-slate-500">مفيش حاجة واضحة في الريفيوهات دي.</li>
                    )}
                  </ul>
                </div>

                <div className="space-y-3">
                  <h4 className="text-sm font-bold text-red-400 border-b border-slate-800 pb-2">
                    الشكاوى المتكررة من المشترين
                  </h4>
                  <ul className="space-y-2.5 text-sm text-slate-300">
                    {product.aiSummary.commonComplaints.map((item, idx) => (
                      <li key={idx} className="leading-snug">
                        <span className="font-mono text-xs text-red-400 ml-1.5">
                          !
                        </span>
                        {item}
                      </li>
                    ))}
                    {product.aiSummary.commonComplaints.length === 0 && (
                      <li className="text-slate-500">مفيش حاجة واضحة في الريفيوهات دي.</li>
                    )}
                  </ul>
                </div>
              </div>
            </div>
          ) : (
            <div className="text-center py-8">
              <p className="text-sm text-slate-400 mb-3">
                اضغط على "إعادة توليد تحليل الذكاء الاصطناعي" لاستخلاص المميزات والعيوب والانطباع العام من المراجعات المحفوظة.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
