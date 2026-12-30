import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };

export const BLUEPRINT_LIMITS = {
  ID_MAX: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  DISPLAY_NAME_MAX: 120,
  AVATAR_URL_MAX: 1000,
  EMAIL_MAX: 255,
  PROFILE_NAME_MAX: 120,
  REGION_MAX: 120,
  CURRENCY_MAX: 10,
  ITEM_NAME_MAX: 200,
  ITEM_DESC_MAX: 500,
  GROUP_NAME_MAX: 120,
  DATE_MAX: 32,
  UNIT_MAX: 40,
  NOTES_MAX: 1000,
  PRICE_SOURCE_MAX: 255,
  PRICE_NOTES_MAX: 500,
  GROUP_DESC_MAX: 300,
  COLOR_MAX: 32,
  ICON_MAX: 64,
  STRATEGY_TITLE_MAX: 200,
  STRATEGY_TEXT_MAX: 600,
  SUBCATEGORY_MAX: 120,
  REASON_MAX: 250,
  INCOME_TYPE_MAX: 60,
  TARIFF_SOURCE_MAX: 160,
  MONTH_KEY_MAX: 10,
  CLOSURE_LABEL_MAX: 32,
  VERSION_MAX: 40,
  REQUEST_DETAILS_MAX: 1000,
  RESOLUTION_NOTE_MAX: 500,
  SUPPLIER_NAME_MAX: 160,
  ACTIVITY_DESC_MAX: 300,
  SHORT_OPTION_MAX: 120,
  SUPPLIERS_LIST_MAX: 40,
  CATEGORIES_LIST_MAX: 40,
  DRAFT_ITEMS_LIST_MAX: 60,
  BRAND_MAX: 100,
  DOC_FILENAME_MAX: 180,
  DOC_MIME_MAX: 100,
  DOC_HASH_MAX: 128,
  DOC_TYPE_MAX: 48,
} as const;

export function isFirebaseConfigured(): boolean {
  return Boolean(
    firebaseConfig?.apiKey &&
      firebaseConfig?.projectId &&
      firebaseConfig?.authDomain &&
      firebaseConfig?.firestoreDatabaseId &&
      firebaseConfig.projectId !== 'remixed-project-id'
  );
}

export function sanitizeFirestoreId(raw: string | undefined | null, prefix = 'rec'): string {
  const cleaned = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, BLUEPRINT_LIMITS.ID_MAX);

  if (cleaned && BLUEPRINT_LIMITS.ID_REGEX.test(cleaned)) {
    return cleaned;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`.slice(
    0,
    BLUEPRINT_LIMITS.ID_MAX
  );
}

export { firebaseConfig };
