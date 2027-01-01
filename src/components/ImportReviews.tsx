import React, { useState } from 'react';
import { AlertCircle, Loader2, Upload } from 'lucide-react';

interface ImportReviewsProps {
  authToken: string | null;
  onImported: (jobId: number) => void;
}

/** Adds reviews the user copied or already has in a file. Nothing is requested from Amazon. */
export const ImportReviews: React.FC<ImportReviewsProps> = ({ authToken, onImported }) => {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (authToken) headers.Authorization = `Bearer ${authToken}`;
      const res = await fetch('/api/import', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url, text: file ? await file.text() : text }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'تعذر إضافة الريفيوهات.');
      setText('');
      setFile(null);
      onImported(data.jobId);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const field =
    'w-full px-4 py-3 text-base bg-slate-950 border border-slate-700 rounded-xl text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-amber-400';

  return (
    <section className="bg-slate-900 border border-slate-800 rounded-2xl p-6 md:p-10">
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-1">
          <h2 className="text-xl font-bold text-white">استيراد ريفيوهات</h2>
          <p className="text-sm text-slate-400">
            انسخ الريفيوهات من صفحة المنتج والصقها، أو اختار ملف CSV أو JSON أو صفحة HTML محفوظة.
          </p>
        </div>
        <label className="block space-y-1.5">
          <span className="text-sm font-bold text-slate-200">رابط المنتج على أمازون</span>
          <input
            type="text"
            inputMode="url"
            dir="ltr"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://www.amazon.com/dp/..."
            className={`${field} font-mono`}
          />
        </label>
        {!file && (
          <label className="block space-y-1.5">
            <span className="text-sm font-bold text-slate-200">الريفيوهات المنسوخة</span>
            <textarea
              dir="auto"
              rows={7}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="ابدأ النسخ من اسم المشتري، وخد معاه النجوم وسطر التاريخ"
              className={field}
            />
          </label>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex items-center gap-2 px-4 py-3 text-sm font-bold text-slate-200 border border-slate-700 rounded-xl hover:bg-slate-800 cursor-pointer focus-within:border-amber-400">
            <Upload className="w-4 h-4" />
            <span className="max-w-48 truncate">{file ? file.name : 'اختار ملف'}</span>
            <input
              type="file"
              accept=".csv,.tsv,.txt,.json,.jsonl,.html,.htm"
              className="sr-only"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {file && (
            <button type="button" onClick={() => setFile(null)} className="text-sm text-slate-400 underline underline-offset-4 cursor-pointer">
              إلغاء الملف
            </button>
          )}
          <button
            type="submit"
            disabled={busy || (!file && !text.trim())}
            className="inline-flex items-center gap-2 px-6 py-3 text-sm font-bold text-slate-950 bg-amber-500 rounded-xl hover:bg-amber-400 disabled:opacity-50 cursor-pointer"
          >
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>ضيف الريفيوهات</span>
          </button>
        </div>
        {error && (
          <div role="alert" className="flex items-start gap-2 text-sm text-red-300 bg-red-950/60 border border-red-800/70 rounded-lg px-4 py-3">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
      </form>
    </section>
  );
};
