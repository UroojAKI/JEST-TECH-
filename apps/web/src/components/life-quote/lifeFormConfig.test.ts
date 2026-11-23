import { describe, expect, it } from 'vitest';
import {
  AVAILABLE_LIFE_INSURERS,
  calculateBmi,
  getCategoryBadgeStyle,
  getLifeCategoryLabel,
  isJointLifeAnnuity,
  isMaskedPii,
  isMinor,
  labelOf,
  PLAN_CATEGORIES,
  resolveQuotePlanCategory,
  SECTION_A_FIELDS,
} from './lifeFormConfig';

describe('Life Insurance Form Config & Underwriting Helpers', () => {
  it('recognizes masked PII while preserving complete values', () => {
    expect(isMaskedPii('XXXXX1234F')).toBe(true);
    expect(isMaskedPii('XXXX-XXXX-9012')).toBe(true);
    expect(isMaskedPii('ABCDE1234F')).toBe(false);
    expect(isMaskedPii('123456789012')).toBe(false);
    expect(isMaskedPii(null)).toBe(false);
  });

  it('calculates BMI accurately from height and weight', () => {
    // 70 kg, 175 cm => 70 / (1.75 * 1.75) = 22.86 => 22.9
    expect(calculateBmi(70, 175)).toBe(22.9);
    // 85 kg, 180 cm => 85 / (1.8 * 1.8) = 26.23 => 26.2
    expect(calculateBmi(85, 180)).toBe(26.2);
    // Invalid / zero inputs
    expect(calculateBmi(0, 175)).toBeNull();
    expect(calculateBmi(70, 0)).toBeNull();
    expect(calculateBmi(null, null)).toBeNull();
  });

  it('determines whether nominee is a minor (< 18 years old)', () => {
    const today = new Date();
    // 10 years ago => minor
    const minorDob = new Date(today.getFullYear() - 10, today.getMonth(), today.getDate()).toISOString().slice(0, 10);
    expect(isMinor(minorDob)).toBe(true);

    // 25 years ago => adult
    const adultDob = new Date(today.getFullYear() - 25, today.getMonth(), today.getDate()).toISOString().slice(0, 10);
    expect(isMinor(adultDob)).toBe(false);

    expect(isMinor(null)).toBe(false);
  });

  it('identifies joint life annuity structures', () => {
    expect(isJointLifeAnnuity('JOINT_LIFE_LAST_SURVIVOR')).toBe(true);
    expect(isJointLifeAnnuity('JOINT_LIFE_WITH_RETURN_OF_PURCHASE_PRICE')).toBe(true);
    expect(isJointLifeAnnuity('LIFE_ANNUITY_SINGLE')).toBe(false);
    expect(isJointLifeAnnuity('LIFE_ANNUITY_RETURN_OF_PURCHASE_PRICE')).toBe(false);
    expect(isJointLifeAnnuity(null)).toBe(false);
  });

  it('configures all 8 IRDAI life plan categories with Section A fields', () => {
    expect(PLAN_CATEGORIES).toHaveLength(8);
    const categoryCodes = PLAN_CATEGORIES.map((c) => c.value);

    expect(categoryCodes).toContain('TERM_LIFE');
    expect(categoryCodes).toContain('TERM_WITH_ROP');
    expect(categoryCodes).toContain('ULIP');
    expect(categoryCodes).toContain('ENDOWMENT');
    expect(categoryCodes).toContain('MONEY_BACK');
    expect(categoryCodes).toContain('WHOLE_LIFE');
    expect(categoryCodes).toContain('CHILD_PLAN');
    expect(categoryCodes).toContain('ANNUITY_PENSION');

    for (const code of categoryCodes) {
      expect(SECTION_A_FIELDS[code]).toBeDefined();
      expect(SECTION_A_FIELDS[code].length).toBeGreaterThan(0);
    }
  });

  it('resolves labels safely via labelOf', () => {
    expect(labelOf(PLAN_CATEGORIES, 'TERM_LIFE')).toBe('Term Life Insurance');
    expect(labelOf(PLAN_CATEGORIES, 'UNKNOWN')).toBe('UNKNOWN');
    expect(labelOf(PLAN_CATEGORIES, null)).toBe('-');
  });

  it('provides comprehensive list of available life insurers', () => {
    expect(AVAILABLE_LIFE_INSURERS.length).toBeGreaterThan(10);
    const names = AVAILABLE_LIFE_INSURERS.map((i) => i.value);
    expect(names).toContain('HDFC Life Insurance Co.');
    expect(names).toContain('Life Insurance Corporation of India (LIC)');
    expect(names).toContain('SBI Life Insurance Co.');
    expect(names).toContain('OTHER');
  });

  it('maps plan categories and Prisma enums to descriptive labels and badge styles', () => {
    expect(getLifeCategoryLabel('TERM_LIFE')).toBe('Term Life Insurance');
    expect(getLifeCategoryLabel('TERM_WITH_ROP')).toBe('Term with Return of Premium (TROP)');
    expect(getLifeCategoryLabel('ULIP')).toBe('Unit Linked Insurance Plan (ULIP)');
    expect(getLifeCategoryLabel('ENDOWMENT')).toBe('Endowment Plan');
    expect(getLifeCategoryLabel('TERM_INSURANCE')).toBe('Term Life Insurance');
    expect(getLifeCategoryLabel(null)).toBe('Term Life Insurance');

    expect(getCategoryBadgeStyle('TERM_LIFE')).toContain('text-blue-700');
    expect(getCategoryBadgeStyle('ULIP')).toContain('text-emerald-700');
    expect(getCategoryBadgeStyle('ENDOWMENT')).toContain('text-amber-700');
    expect(getCategoryBadgeStyle('WHOLE_LIFE')).toContain('text-purple-700');
    expect(getCategoryBadgeStyle('CHILD_PLAN')).toContain('text-rose-700');
    expect(getCategoryBadgeStyle('ANNUITY_PENSION')).toContain('text-teal-700');
    expect(getCategoryBadgeStyle('Term Life Insurance')).toContain('text-blue-700');
    expect(getCategoryBadgeStyle('INDIVIDUAL_PURE_RISK')).toContain('text-blue-700');
  });

  it('resolves quote plan category safely without confusing policyType INDIVIDUAL_PURE_RISK', () => {
    // Quote with lifeMetadata.planCategory
    expect(
      resolveQuotePlanCategory({ lifeMetadata: { planCategory: 'ULIP' } }, 'TERM_LIFE')
    ).toBe('ULIP');

    // Quote with lifePlanCategory from Prisma enum
    expect(
      resolveQuotePlanCategory({ lifePlanCategory: 'SAVINGS_PLANS' }, 'TERM_LIFE')
    ).toBe('SAVINGS_PLANS');

    // Quote with only lifePolicyType: INDIVIDUAL_PURE_RISK (must NOT return INDIVIDUAL_PURE_RISK)
    expect(
      resolveQuotePlanCategory({ lifePolicyType: 'INDIVIDUAL_PURE_RISK' }, 'TERM_LIFE')
    ).toBe('TERM_LIFE');

    // Quote with null/undefined values falling back to case category
    expect(resolveQuotePlanCategory({}, 'CHILD_PLAN')).toBe('CHILD_PLAN');
    expect(resolveQuotePlanCategory(null, 'WHOLE_LIFE')).toBe('WHOLE_LIFE');
  });
});

