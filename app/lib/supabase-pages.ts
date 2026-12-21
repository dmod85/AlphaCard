export const SUPABASE_PAGE_SIZE = 1000;

/**
 * Fetch every row of a Supabase query past the 1,000-row response cap by
 * walking .range(from, to) pages. The caller must apply a deterministic
 * order (include a unique tiebreaker such as id) so pages don't overlap.
 */
export async function fetchAllPages<T>(
    buildPage: (
        from: number,
        to: number
    ) => PromiseLike<{ data: T[] | null; error: unknown }>,
    pageSize = SUPABASE_PAGE_SIZE
): Promise<T[]> {
    const rows: T[] = [];
    for (let from = 0; ; from += pageSize) {
        const { data, error } = await buildPage(from, from + pageSize - 1);
        if (error) throw error;
        const batch = data ?? [];
        rows.push(...batch);
        if (batch.length < pageSize) break;
    }
    return rows;
}
