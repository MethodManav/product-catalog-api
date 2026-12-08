export interface ProductListKeyParams {
  page: number;
  limit: number;
  category?: string;
  isActive?: boolean;
}

export const PRODUCT_LIST_KEY_PATTERN = 'catalog:products:list:*';

export function escapeRedisGlob(value: string): string {
  return value.replace(/[\\*?[\]]/g, '\\$&');
}

export function productDetailKey(id: string): string {
  return `catalog:product:${id}`;
}

export function productListKey(params: ProductListKeyParams): string {
  const categoryPart = params.category ?? 'all';
  const activePart = params.isActive === undefined ? 'all' : String(params.isActive);
  return `catalog:products:list:page=${params.page}:limit=${params.limit}:category=${categoryPart}:active=${activePart}`;
}

export function productListPatternForCategory(category: string): string {
  return `catalog:products:list:page=*:limit=*:category=${escapeRedisGlob(category)}:*`;
}

export function getAffectedListPatterns(categories: Array<string | undefined>): string[] {
  const normalized = new Set<string>(['all']);
  for (const cat of categories) {
    if (cat && cat.trim() !== '') {
      normalized.add(cat.trim().toLowerCase());
    }
  }
  return Array.from(normalized).map(productListPatternForCategory);
}
