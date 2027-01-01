const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const TB = GB * 1024;

/**
 * A size in binary units with the number in the UI language: "1.80 TB", "1.5 GB", "12 MB",
 * "3 KB", "40 B" (two decimals for TB, as Windows shows a drive; one for GB).
 */
export function formatBytes(bytes: number, locale: string): string {
    const [value, unit, decimals] = bytes >= TB ? [bytes / TB, 'TB', 2] as const
        : bytes >= GB ? [bytes / GB, 'GB', 1] as const
        : bytes >= MB ? [bytes / MB, 'MB', 0] as const
        : bytes >= KB ? [bytes / KB, 'KB', 0] as const
        : [bytes, 'B', 0] as const;
    const text = value.toLocaleString(locale, { minimumFractionDigits: decimals, maximumFractionDigits: decimals, useGrouping: false });
    return `${text} ${unit}`;
}
