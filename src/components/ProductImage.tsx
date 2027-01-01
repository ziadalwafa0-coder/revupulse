import React, { useState } from 'react';
import { Package } from 'lucide-react';

interface ProductImageProps {
  src: string;
  alt: string;
  className?: string;
}

export const ProductImage: React.FC<ProductImageProps> = ({
  src,
  alt,
  className = 'w-24 h-24',
}) => {
  const [failed, setFailed] = useState(false);

  if (!src || failed) {
    return (
      <div
        className={`${className} flex flex-col items-center justify-center rounded-xl bg-slate-800/80 border border-slate-700 text-slate-400 p-2 text-center select-none`}
      >
        <Package className="w-6 h-6 text-slate-400 mb-1" />
        <span className="text-[11px] font-medium leading-tight line-clamp-2">
          {alt}
        </span>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${className} object-cover rounded-xl border border-slate-700 bg-white`}
    />
  );
};
