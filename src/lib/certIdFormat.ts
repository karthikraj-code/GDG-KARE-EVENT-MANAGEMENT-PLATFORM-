export const DEFAULT_GROUP3_CERT_ID_FORMAT = 'KARE/CSE/ReBuildX/II/{sno}'
export const DEFAULT_EE_CREDIT_CERT_ID_FORMAT = 'AUTO'

/**
 * Returns true when the configured format means automatic deterministic random IDs (GDG-KARE-XXXX-XXXX).
 */
export function isAutoRandomCertIdFormat(format?: string | null): boolean {
    if (!format) return true
    const clean = format.trim().toLowerCase()
    return clean === '' || clean === 'auto' || clean === 'random' || clean === '{random}'
}

/**
 * Formats a sequential certificate ID from a user-provided pattern and 1-based serial number.
 * Supports `{sno}`, `{no}`, `{cert.no}`, `{cert_no}`, `{sno2}`, `{sno3}`, or plain prefixes like `KARE/CSE/ReBuildX/II/`.
 */
export function formatSequentialCertId(format: string, sNo: number): string {
    const raw = (format || '').trim()
    if (!raw) return String(sNo)

    const padded2Pattern = /\{(?:sno2|0sno)\}/gi
    const padded3Pattern = /\{sno3\}/gi
    const plainPlaceholderPattern = /\{(?:sno|s\.?no\.?|no|cert\.?\s*no\.?|cert_no)\}/gi

    if (padded2Pattern.test(raw) || padded3Pattern.test(raw) || plainPlaceholderPattern.test(raw)) {
        return raw
            .replace(/\{(?:sno2|0sno)\}/gi, String(sNo).padStart(2, '0'))
            .replace(/\{sno3\}/gi, String(sNo).padStart(3, '0'))
            .replace(/\{(?:sno|s\.?no\.?|no|cert\.?\s*no\.?|cert_no)\}/gi, String(sNo))
    }

    if (raw.endsWith('/') || raw.endsWith('-') || raw.endsWith('_')) {
        return `${raw}${sNo}`
    }

    return `${raw}/${sNo}`
}

/**
 * 2nd year participants belong to Non CGPA Group 3; all remaining years belong to EE Credit.
 */
export function determineCategoryByYear(yearStr?: string | null): 'Group 3' | 'EE Credit' {
    if (!yearStr) return 'EE Credit'
    const clean = String(yearStr).toLowerCase().trim()
    if (clean.includes('2nd') || clean.includes('second') || /^2(\s|$|nd)/.test(clean)) {
        return 'Group 3'
    }
    return 'EE Credit'
}

/**
 * Generates a deterministic, unique cryptographic-style certificate ID (GDG-KARE-XXXX-XXXX)
 * with complete separation between DB and Excel sources.
 */
export function generateDeterministicCertCode(
    identifier: string,
    tier: string = '',
    source: 'db' | 'excel' = 'db'
): string {
    const salt = source === 'excel' ? 'GDG_KARE_EXCEL_SPREADSHEET_2026' : 'GDG_KARE_DATABASE_STUDENT_2026'
    const input = `${identifier.trim().toUpperCase()}::${tier.trim().toUpperCase()}::${salt}`
    let h1 = source === 'excel' ? 0xcafebabe : 0xdeadbeef
    let h2 = source === 'excel' ? 0x8badf00d : 0x41c6ce57
    for (let i = 0; i < input.length; i++) {
        const ch = input.charCodeAt(i)
        h1 = Math.imul(h1 ^ ch, 2654435761)
        h2 = Math.imul(h2 ^ ch, 1597334677)
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)

    const partA = Math.abs(h1).toString(36).padStart(4, '0').slice(-4).toUpperCase()
    const partB = Math.abs(h2).toString(36).padStart(4, '0').slice(-4).toUpperCase()
    return `GDG-KARE-${partA}-${partB}`
}
