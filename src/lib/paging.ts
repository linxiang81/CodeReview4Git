export const PAGE_SIZE_OPTIONS = [20, 50, 100]
export const DEFAULT_PAGE_SIZE = 20
const MAX_PAGE = 100000

export type Paging = { page: number; pageSize: number; offset: number }

/** 解析 page/pageSize 查询参数；非法值回退默认（page=1，pageSize=20） */
export function parsePagingParams(params: {
  page?: string | null
  pageSize?: string | null
}): Paging {
  const size = Number(params.pageSize ?? NaN)
  const pageSize = PAGE_SIZE_OPTIONS.includes(size) ? size : DEFAULT_PAGE_SIZE
  const rawPage = Number(params.page ?? NaN)
  const page =
    Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(rawPage, MAX_PAGE) : 1
  return { page, pageSize, offset: (page - 1) * pageSize }
}
