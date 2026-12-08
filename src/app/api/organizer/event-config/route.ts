import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { createAdminClient } from '@/utils/supabase/server'
import { NextResponse } from 'next/server'
import { ensureDbUser } from '@/lib/ensureUser'
import {
    DEFAULT_EE_CREDIT_CERT_ID_FORMAT,
    DEFAULT_GROUP3_CERT_ID_FORMAT,
    determineCategoryByYear,
    formatSequentialCertId,
    generateDeterministicCertCode,
    isAutoRandomCertIdFormat
} from '@/lib/certIdFormat'

export const dynamic = 'force-dynamic'

/**
 * Updates existing certificates in Supabase for a specific participant category ('Group 3' or 'EE Credit')
 * using a two-step temporary code swap to avoid unique constraint collisions.
 */
async function syncCategoryCertificateIds(
    supabase: any,
    targetCategory: 'Group 3' | 'EE Credit',
    format: string
): Promise<number> {
    let users: any[] | null = null
    const res = await supabase
        .from('users')
        .select('id, name, reg_no, year, category, created_at')
        .eq('role', 'participant')
        .order('created_at', { ascending: false })

    if (res.error && (res.error.code === 'PGRST204' || res.error.message?.includes('category'))) {
        const fallback = await supabase
            .from('users')
            .select('id, name, reg_no, year, created_at')
            .eq('role', 'participant')
            .order('created_at', { ascending: false })
        users = fallback.data
    } else {
        users = res.data
    }

    if (!users || users.length === 0) return 0

    const categoryUsers = users.filter(u => {
        const cat = u.category || determineCategoryByYear(u.year)
        return cat === targetCategory
    })

    if (categoryUsers.length === 0) return 0

    const { data: existingCerts, error: certsErr } = await supabase
        .from('certificates')
        .select('id, user_id, reg_no, certificate_code, award_tier, template_name, metadata')

    if (certsErr || !existingCerts || existingCerts.length === 0) return 0

    const ts = Date.now()
    const prefix = targetCategory === 'Group 3' ? 'G3' : 'EE'
    const updates: Array<{ certId: string; newCode: string; sNo: number; metadata: any }> = []

    for (let i = 0; i < categoryUsers.length; i++) {
        const u = categoryUsers[i]
        const sNo = i + 1
        const cleanReg = (u.reg_no || '').trim().toLowerCase()
        const matchedCerts = existingCerts.filter((c: any) =>
            (c.user_id && c.user_id === u.id) ||
            (cleanReg && c.reg_no && c.reg_no.trim().toLowerCase() === cleanReg)
        )

        for (const cert of matchedCerts) {
            const tier = cert.award_tier || cert.template_name || 'Participation'
            const identifier = cleanReg || u.id || u.name || 'STUDENT'
            const newCode = isAutoRandomCertIdFormat(format)
                ? generateDeterministicCertCode(identifier, tier, 'db')
                : formatSequentialCertId(format, sNo)

            if (cert.certificate_code !== newCode) {
                updates.push({
                    certId: cert.id,
                    newCode,
                    sNo,
                    metadata: {
                        ...(cert.metadata || {}),
                        [`${prefix.toLowerCase()}_sno`]: sNo,
                        updated_at: new Date().toISOString()
                    }
                })
            }
        }
    }

    if (updates.length === 0) return 0

    // Pass 1: assign temporary codes to prevent duplicate key collisions during sequential swaps
    await Promise.all(
        updates.map((item, idx) =>
            supabase
                .from('certificates')
                .update({ certificate_code: `TEMP_${prefix}_${idx}_${ts}` })
                .eq('id', item.certId)
        )
    )

    // Pass 2: assign final codes
    let updatedCount = 0
    for (const item of updates) {
        const { error: upErr } = await supabase
            .from('certificates')
            .update({
                certificate_code: item.newCode,
                metadata: item.metadata
            })
            .eq('id', item.certId)
        if (!upErr) updatedCount++
    }

    return updatedCount
}

export async function GET() {
    try {
        const session = await getServerSession(authOptions)
        const user = session?.user as any

        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const supabase = await createAdminClient()
        const dbUser = await ensureDbUser(user)
        const isOrganizer = user.role === 'organizer' || dbUser?.role === 'organizer'

        if (!isOrganizer) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }

        // 1. Try reading from certificate_templates with tier = 'event_config'
        try {
            const { data: configRow, error: configError } = await supabase
                .from('certificate_templates')
                .select('*')
                .eq('tier', 'event_config')
                .maybeSingle()

            if (!configError && configRow) {
                const layout = (configRow.layout as any) || {}
                const dbEventName = layout.dbEventName || configRow.file_name || 'GDG-KARE Event Management Platform'
                const excelEventName = layout.excelEventName || 'GDG-KARE Event'
                const group3CertIdFormat = layout.group3CertIdFormat ?? DEFAULT_GROUP3_CERT_ID_FORMAT
                const eeCreditCertIdFormat = layout.eeCreditCertIdFormat ?? DEFAULT_EE_CREDIT_CERT_ID_FORMAT
                return NextResponse.json({
                    success: true,
                    dbEventName,
                    excelEventName,
                    group3CertIdFormat,
                    eeCreditCertIdFormat
                })
            }
        } catch (templateErr) {
            console.warn('Could not read event_config from certificate_templates:', templateErr)
        }

        // 2. Fallback: check latest certificate record in certificates table
        try {
            const { data: latestCert, error: certError } = await supabase
                .from('certificates')
                .select('event_name, metadata')
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle()

            if (!certError && latestCert) {
                const eventName = latestCert.event_name || (latestCert.metadata as any)?.event_name
                if (eventName) {
                    return NextResponse.json({
                        success: true,
                        dbEventName: eventName,
                        excelEventName: 'GDG-KARE Event',
                        group3CertIdFormat: DEFAULT_GROUP3_CERT_ID_FORMAT,
                        eeCreditCertIdFormat: DEFAULT_EE_CREDIT_CERT_ID_FORMAT
                    })
                }
            }
        } catch (certErr) {
            console.warn('Could not read event_name from certificates table:', certErr)
        }

        return NextResponse.json({
            success: true,
            dbEventName: 'GDG-KARE Event Management Platform',
            excelEventName: 'GDG-KARE Event',
            group3CertIdFormat: DEFAULT_GROUP3_CERT_ID_FORMAT,
            eeCreditCertIdFormat: DEFAULT_EE_CREDIT_CERT_ID_FORMAT
        })
    } catch (err: any) {
        console.error('Error fetching event config:', err)
        return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 })
    }
}

export async function PUT(request: Request) {
    try {
        const session = await getServerSession(authOptions)
        const user = session?.user as any

        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const supabase = await createAdminClient()
        const dbUser = await ensureDbUser(user)
        const isOrganizer = user.role === 'organizer' || dbUser?.role === 'organizer'

        if (!isOrganizer) {
            return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
        }

        const body = await request.json()
        const {
            dbEventName,
            excelEventName,
            group3CertIdFormat,
            eeCreditCertIdFormat,
            syncGroup3Ids,
            syncEeCreditIds
        } = body

        const cleanDbEventName = typeof dbEventName === 'string' && dbEventName.trim()
            ? dbEventName.trim()
            : undefined

        const cleanExcelEventName = typeof excelEventName === 'string' && excelEventName.trim()
            ? excelEventName.trim()
            : undefined

        const cleanGroup3Format = typeof group3CertIdFormat === 'string'
            ? (group3CertIdFormat.trim() || 'AUTO')
            : undefined

        const cleanEeFormat = typeof eeCreditCertIdFormat === 'string'
            ? (eeCreditCertIdFormat.trim() || 'AUTO')
            : undefined

        let mergedGroup3Format = DEFAULT_GROUP3_CERT_ID_FORMAT
        let mergedEeFormat = DEFAULT_EE_CREDIT_CERT_ID_FORMAT

        // 1. Persist to certificate_templates with tier = 'event_config'
        try {
            // First fetch existing to merge
            const { data: existing } = await supabase
                .from('certificate_templates')
                .select('*')
                .eq('tier', 'event_config')
                .maybeSingle()

            const existingLayout = (existing?.layout as any) || {}
            const mergedDbEventName = cleanDbEventName ?? existingLayout.dbEventName ?? existing?.file_name ?? 'GDG-KARE Event Management Platform'
            const mergedExcelEventName = cleanExcelEventName ?? existingLayout.excelEventName ?? 'GDG-KARE Event'
            mergedGroup3Format = cleanGroup3Format ?? existingLayout.group3CertIdFormat ?? DEFAULT_GROUP3_CERT_ID_FORMAT
            mergedEeFormat = cleanEeFormat ?? existingLayout.eeCreditCertIdFormat ?? DEFAULT_EE_CREDIT_CERT_ID_FORMAT

            await supabase
                .from('certificate_templates')
                .upsert({
                    tier: 'event_config',
                    file_name: mergedDbEventName,
                    image_data_url: 'data:text/plain;base64,',
                    dimensions: { width: 1920, height: 1080 },
                    layout: {
                        dbEventName: mergedDbEventName,
                        excelEventName: mergedExcelEventName,
                        group3CertIdFormat: mergedGroup3Format,
                        eeCreditCertIdFormat: mergedEeFormat,
                        updated_at: new Date().toISOString()
                    },
                    updated_at: new Date().toISOString()
                }, { onConflict: 'tier' })
        } catch (templateSaveErr) {
            console.warn('Could not persist event_config to certificate_templates:', templateSaveErr)
        }

        // 2. If dbEventName was updated, synchronize all existing records in certificates table
        if (cleanDbEventName) {
            try {
                await supabase
                    .from('certificates')
                    .update({ event_name: cleanDbEventName })
                    .neq('id', '00000000-0000-0000-0000-000000000000')
            } catch (certUpdateErr) {
                console.warn('Could not update certificates.event_name column:', certUpdateErr)
            }
        }

        // 3. Synchronize existing DB certificate IDs if requested
        let group3UpdatedCount = 0
        let eeCreditUpdatedCount = 0
        if (syncGroup3Ids) {
            group3UpdatedCount = await syncCategoryCertificateIds(supabase, 'Group 3', mergedGroup3Format)
        }
        if (syncEeCreditIds) {
            eeCreditUpdatedCount = await syncCategoryCertificateIds(supabase, 'EE Credit', mergedEeFormat)
        }

        return NextResponse.json({
            success: true,
            dbEventName: cleanDbEventName,
            excelEventName: cleanExcelEventName,
            group3CertIdFormat: mergedGroup3Format,
            eeCreditCertIdFormat: mergedEeFormat,
            group3UpdatedCount,
            eeCreditUpdatedCount
        })
    } catch (err: any) {
        console.error('Error updating event config:', err)
        return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 })
    }
}

