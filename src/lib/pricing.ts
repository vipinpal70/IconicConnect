/**
 * src/lib/pricing.ts
 * Purpose: Frontend-compatible price calculation logic matching PostgreSQL rules.
 * Authors: Antigravity AI
 */

import type {
  CasePricingInput,
  Arch,
  CrownBridgeSubCategory,
  ImplantSubCategory,
  ImplantType,
  ApplianceType,
  OcclusionType,
  DentureSubCategory,
  CosmeticsSubCategory,
  ModelCaseType
} from '@/src/types/pricing'

// Matches the '3D Model' catalog base default (§4/§7,
// 3d-model-implement-plan.md) — legacy /api/billing has no per-tooth
// counting, so it only ever bills the flat base price for this category,
// deliberately ignoring Die/Articulator/Drain Holes add-ons.
const MODEL_BASE_PRICE = 3.5

const MODEL_CASE_TYPES: readonly ModelCaseType[] = [
  'Full Arch Model', 'Quad Model', 'Contact Model', 'Horse Shoe Model', 'Implant Model'
]

const ARCH_PRICE: Record<Arch, number> = {
  'Upper': 5,
  'Lower': 5,
  'Both Arches': 10,
}

const CB_PRICE: Record<CrownBridgeSubCategory, number> = {
  Crown: 10,
  Bridge: 10,
  Cutback: 10,
  Coping: 10,
  'Screw Retained': 10,
  'In-Lay': 10,
  'On-Lay': 10,
}

// The product a saved case type names, spelled as in the price list. Case, spaces and hyphens don't matter.
function crownBridgeProduct(caseType: string): CrownBridgeSubCategory {
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '')
  const product = (Object.keys(CB_PRICE) as CrownBridgeSubCategory[]).find((name) => plain(name) === plain(caseType))
  return product ?? (plain(caseType).includes('bridge') ? 'Bridge' : 'Crown')
}

const APPLIANCE_PRICES: Record<string, Record<string, Record<string, number>>> = {
  'Night Guards': {
    'Even Occlusion': { Upper: 10, Lower: 10, 'Both Arches': 20 },
    'Custom':         { Upper: 15, Lower: 15, 'Both Arches': 25 },
  },
  'Sport Guards': {
    '_none':          { Upper: 10, Lower: 10, 'Both Arches': 20 },
    'Even Occlusion': { Upper: 10, Lower: 10, 'Both Arches': 20 },
    'Custom':         { Upper: 15, Lower: 15, 'Both Arches': 25 },
  },
  'Mouth Guards': { '_none': { Upper: 10, Lower: 10, 'Both Arches': 20 } },
  'NTI':          { '_none': { Upper: 10, Lower: 10, 'Both Arches': 20 } },
}

export function calculateCasePrice(input: CasePricingInput): number {
  switch (input.category) {
    case 'Crown & Bridge':
      return CB_PRICE[input.subCategory] ?? 0

    case 'Implants': {
      const cbKey = input.type === 'On-Lay' ? 'Crown' : input.type
      return 10 + (CB_PRICE[cbKey] ?? 0)
    }

    case 'Appliances': {
      const occKey = input.occlusionType ?? '_none'
      return APPLIANCE_PRICES[input.applianceType]?.[occKey]?.[input.arch] ?? 0
    }

    case 'Dentures':
    case 'Cosmetics':
      return 10 + ARCH_PRICE[input.arch]

    case '3D Model':
      return MODEL_BASE_PRICE

    default:
      return 0
  }
}

/**
 * Maps unstructured or semi-structured subTypeData JSON fields from the database
 * to the strict type-safe CasePricingInput model.
 */
export function mapCaseToPricingInput(category: string, subTypeData: any): CasePricingInput | null {
  if (!category) return null

  const normalizedCategory = category.toLowerCase().trim()
  const data = subTypeData || {}

  // 1. Crown & Bridge
  if (normalizedCategory === 'crown & bridge' || normalizedCategory === 'crown & bridges') {
    const subCategory = data.sub_category || data.subCategory || data.caseType || 'Crown'

    return {
      category: 'Crown & Bridge',
      subCategory: crownBridgeProduct(String(subCategory)),
    }
  }

  // 2. Implants
  if (normalizedCategory === 'implant' || normalizedCategory === 'implants') {
    const subCat = data.sub_category || data.subCategory || data.caseType1 || 'Ti-Base'
    const subCatStr = String(subCat).trim().toLowerCase()
    let finalSubCat: ImplantSubCategory = 'Ti-Base'
    if (subCatStr.includes('robotic')) {
      finalSubCat = 'Robotic'
    } else if (subCatStr.includes('custom')) {
      finalSubCat = 'Custom'
    }

    const type = data.type || data.caseType2 || 'Crown'
    const typeStr = String(type).trim().toLowerCase()
    let finalType: ImplantType = 'Crown'
    if (typeStr.includes('bridge')) {
      finalType = 'Bridge'
    } else if (typeStr.includes('on-lay') || typeStr.includes('onlay')) {
      finalType = 'On-Lay'
    }

    return {
      category: 'Implants',
      subCategory: finalSubCat,
      type: finalType,
    }
  }

  // 3. Appliances
  if (normalizedCategory === 'appliances' || normalizedCategory === 'appliance') {
    const appType = data.appliance_type || data.applianceType || data.caseType1 || 'Night Guards'
    const appTypeStr = String(appType).trim().toLowerCase()
    let finalAppType: ApplianceType = 'Night Guards'
    // "Spot Guards" was a typo for Sport Guards, since corrected in the price list
    if (appTypeStr.includes('sport') || appTypeStr.includes('spot')) {
      finalAppType = 'Sport Guards'
    } else if (appTypeStr.includes('mouth')) {
      finalAppType = 'Mouth Guards'
    } else if (appTypeStr.includes('nti')) {
      finalAppType = 'NTI'
    }

    const occlusion = data.occlusion_type || data.occlusionType || data.occlusion || null
    let finalOcclusion: OcclusionType | undefined = undefined
    if (occlusion) {
      const occStr = String(occlusion).trim().toLowerCase()
      if (occStr.includes('even')) {
        finalOcclusion = 'Even Occlusion'
      } else if (occStr.includes('custom')) {
        finalOcclusion = 'Custom'
      }
    }

    const arch = data.arch || data.caseType2 || 'Upper'
    const archStr = String(arch).trim().toLowerCase()
    let finalArch: Arch = 'Upper'
    if (archStr.includes('lower')) {
      finalArch = 'Lower'
    } else if (archStr.includes('both') || archStr.includes('full')) {
      finalArch = 'Both Arches'
    }

    return {
      category: 'Appliances',
      applianceType: finalAppType,
      occlusionType: finalOcclusion,
      arch: finalArch,
    }
  }

  // 4. Dentures
  if (normalizedCategory === 'denture' || normalizedCategory === 'dentures') {
    const subCat = data.sub_category || data.subCategory || data.caseType1 || 'Full Denture'
    const subCatStr = String(subCat).trim().toLowerCase()
    let finalSubCat: DentureSubCategory = 'Full Denture'
    if (subCatStr.includes('reference')) {
      finalSubCat = 'Reference Denture'
    } else if (subCatStr.includes('copy')) {
      finalSubCat = 'Copy Denture'
    } else if (subCatStr.includes('immediate')) {
      finalSubCat = 'Immediate Denture'
    } else if (subCatStr.includes('partial')) {
      finalSubCat = 'Partial Denture'
    }

    const arch = data.arch || data.caseType2 || 'Upper'
    const archStr = String(arch).trim().toLowerCase()
    let finalArch: Arch = 'Upper'
    if (archStr.includes('lower')) {
      finalArch = 'Lower'
    } else if (archStr.includes('both') || archStr.includes('full')) {
      finalArch = 'Both Arches'
    }

    return {
      category: 'Dentures',
      subCategory: finalSubCat,
      arch: finalArch,
    }
  }

  // 5. Cosmetics
  if (normalizedCategory === 'cosmetics' || normalizedCategory === 'cosmetic') {
    const subCat = data.sub_category || data.subCategory || data.caseType || data.caseType1 || 'Veneers'
    const subCatStr = String(subCat).trim().toLowerCase()
    let finalSubCat: CosmeticsSubCategory = 'Veneers'
    if (subCatStr.includes('digital') || subCatStr.includes('wax')) {
      finalSubCat = 'Digital Wax Up'
    } else if (subCatStr.includes('snap')) {
      finalSubCat = 'Snap on Smile'
    }

    const arch = data.arch || data.caseType2 || 'Upper'
    const archStr = String(arch).trim().toLowerCase()
    let finalArch: Arch = 'Upper'
    if (archStr.includes('lower')) {
      finalArch = 'Lower'
    } else if (archStr.includes('both') || archStr.includes('full')) {
      finalArch = 'Both Arches'
    }

    return {
      category: 'Cosmetics',
      subCategory: finalSubCat,
      arch: finalArch,
    }
  }

  // 6. 3D Model
  if (normalizedCategory === '3d model') {
    const caseType1 = data.caseType1 as string | undefined
    const finalSubCat: ModelCaseType = MODEL_CASE_TYPES.includes(caseType1 as ModelCaseType)
      ? (caseType1 as ModelCaseType)
      : 'Full Arch Model'

    return {
      category: '3D Model',
      subCategory: finalSubCat,
      die: String(data.die).toLowerCase() === 'yes',
      articulator: String(data.articulator).toLowerCase() === 'yes',
      drainHoles: String(data.drainHoles).toLowerCase() === 'yes',
    }
  }

  return null
}

/**
 * Resolves the (category, subCategory) pair a case should be priced against —
 * the subCategory field name differs per category on CasePricingInput
 * (Appliances -> applianceType, Implants -> type, everything else -> subCategory).
 */
export function resolveCaseSubCategory(category: string, subTypeData: unknown): string | null {
  const input = mapCaseToPricingInput(category, subTypeData)
  if (!input) return null
  if (input.category === 'Appliances') return input.applianceType
  if (input.category === 'Implants') return input.type
  return input.subCategory
}
