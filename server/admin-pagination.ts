export interface AdminPagination {
  page: number
  page_size: number
  total: number
  total_pages: number
}

export function buildAdminPagination(page: number, pageSize: number, total: number): AdminPagination {
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize)
  return {
    page: totalPages === 0 ? 1 : Math.min(page, totalPages),
    page_size: pageSize,
    total,
    total_pages: totalPages,
  }
}
