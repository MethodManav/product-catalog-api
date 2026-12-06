export interface ProductListKeyParams {
  page: number;
  limit: number;
  category?: string;
  isActive?: boolean;
}

export function productDetailKey(id: string): string {
  return `catalog:product:${id}`;
}

export function productListKey(params: ProductListKeyParams): string {
  const categoryPart = params.category ?? 'all';
  const activePart = params.isActive === undefined ? 'all' : String(params.isActive);
  return `catalog:products:list:page=${params.page}:limit=${params.limit}:category=${categoryPart}:active=${activePart}`;
}

