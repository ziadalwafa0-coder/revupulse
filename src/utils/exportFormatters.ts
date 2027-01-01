export interface ExportableReview {
  reviewId: string;
  reviewerName: string | null;
  rating: number | null;
  title: string | null;
  body: string;
  reviewDate: string | null;
  verifiedPurchase: boolean | null;
  helpfulVotes: number | null;
  variant: string | null;
  mediaUrls: string[];
  vineVoice: boolean | null;
  country: string | null;
  sourceUrl: string | null;
  textKind: string | null;
  origin: string | null;
}

export interface ExportableProduct {
  asin: string;
  marketplace: string;
  title: string | null;
  brand: string | null;
  price: string | null;
  averageRating: string | number | null;
  totalReviews: number;
  canonicalUrl: string;
}

/** An empty cell means the source does not say. */
const yesNo = (value: boolean | null) => (value === null ? '' : value ? 'Yes' : 'No');

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  // Prevent CSV formula injection by prefixing dangerous leading chars with single quote
  const sanitized = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(sanitized)) {
    return `"${sanitized.replace(/"/g, '""')}"`;
  }
  return sanitized;
}

export function formatReviewsToCsv(
  product: ExportableProduct,
  reviewsList: ExportableReview[]
): string {
  const headers = [
    'ASIN',
    'Marketplace',
    'Product Title',
    'Review ID',
    'Rating',
    'Review Title',
    'Review Body',
    'Reviewer Name',
    'Review Date',
    'Verified Purchase',
    'Helpful Votes',
    'Variant',
    'Country',
    'Vine Voice',
    'Media Count',
    'Media URLs',
    'Text Kind',
    'Origin',
    'Source URL',
  ];

  const rows = reviewsList.map((r) =>
    [
      product.asin,
      product.marketplace,
      product.title,
      r.reviewId,
      r.rating,
      r.title,
      r.body,
      r.reviewerName,
      r.reviewDate,
      yesNo(r.verifiedPurchase),
      r.helpfulVotes,
      r.variant ?? '',
      r.country,
      yesNo(r.vineVoice),
      r.mediaUrls?.length ?? 0,
      (r.mediaUrls ?? []).join(' | '),
      r.textKind,
      r.origin,
      r.sourceUrl,
    ]
      .map(escapeCsvCell)
      .join(',')
  );

  return '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
}

export function formatReviewsToJson(
  product: ExportableProduct,
  reviewsList: ExportableReview[]
): string {
  return JSON.stringify(
    {
      exportedAt: new Date().toISOString(),
      product: {
        asin: product.asin,
        marketplace: product.marketplace,
        title: product.title,
        brand: product.brand,
        price: product.price,
        averageRating: product.averageRating === null ? null : Number(product.averageRating),
        totalReviews: product.totalReviews,
        canonicalUrl: product.canonicalUrl,
      },
      count: reviewsList.length,
      reviews: reviewsList,
    },
    null,
    2
  );
}

function escapeXml(str: string | null): string {
  return (str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates an Excel-compatible SpreadsheetML workbook (.xlsx / Excel XML format)
 * with styled header row, product summary sheet, and full reviews sheet.
 */
export function formatReviewsToExcelXml(
  product: ExportableProduct,
  reviewsList: ExportableReview[]
): string {
  const headers = [
    'ASIN',
    'Marketplace',
    'Review ID',
    'Rating',
    'Title',
    'Body',
    'Reviewer',
    'Date',
    'Verified Purchase',
    'Helpful Votes',
    'Variant',
    'Country',
    'Media Count',
    'Text Kind',
    'Origin',
    'Source URL',
  ];

  const numberCell = (n: number | null) =>
    n === null ? '<Cell/>' : `<Cell><Data ss:Type="Number">${Number(n)}</Data></Cell>`;

  const headerCells = headers
    .map((h) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
    .join('');

  const dataRows = reviewsList
    .map((r) => {
      const safeTitle = r.title && /^[=+\-@]/.test(r.title) ? `'${r.title}` : r.title;
      const safeBody = /^[=+\-@]/.test(r.body) ? `'${r.body}` : r.body;
      return `<Row>
        <Cell><Data ss:Type="String">${escapeXml(product.asin)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(product.marketplace)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.reviewId)}</Data></Cell>
        ${numberCell(r.rating)}
        <Cell><Data ss:Type="String">${escapeXml(safeTitle)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(safeBody)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.reviewerName)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.reviewDate)}</Data></Cell>
        <Cell><Data ss:Type="String">${yesNo(r.verifiedPurchase)}</Data></Cell>
        ${numberCell(r.helpfulVotes)}
        <Cell><Data ss:Type="String">${escapeXml(r.variant ?? '')}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.country)}</Data></Cell>
        <Cell><Data ss:Type="Number">${r.mediaUrls?.length ?? 0}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.textKind)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.origin)}</Data></Cell>
        <Cell><Data ss:Type="String">${escapeXml(r.sourceUrl)}</Data></Cell>
      </Row>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles>
    <Style ss:ID="Header">
      <Font ss:Bold="1" ss:Color="#FFFFFF"/>
      <Interior ss:Color="#0F172A" ss:Pattern="Solid"/>
    </Style>
  </Styles>
  <Worksheet ss:Name="Amazon Reviews (${escapeXml(product.asin)})">
    <Table>
      <Row>${headerCells}</Row>
      ${dataRows}
    </Table>
  </Worksheet>
</Workbook>`;
}
