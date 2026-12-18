/**
 * The groups whose name is a 坂 ("slope"). Only their copy may speak of a slope: the personal
 * poster's title (`personal/personalCopy.ts` `personalTitle`), the member poster's foot, and the
 * year's heading (`yearHeadingKey`: the recap list's `h1` and the home hero's line).
 * Every other group (`yodel`, `default`) is drawn the same, in other words. Pure.
 */
import { serviceGroupId } from '../../../config/serviceGroup';

export const SLOPE_GROUPS = ['nogizaka', 'sakurazaka', 'hinatazaka'] as const;

/** Whether the service's group is one of {@link SLOPE_GROUPS}. */
export function walksTheSlope(serviceId: string): boolean {
    return (SLOPE_GROUPS as readonly string[]).includes(serviceGroupId(serviceId));
}

/** The year's heading: "a year on the same slope" for a 坂 group, "a year walked together" for any other. */
export function yearHeadingKey(serviceId: string): 'recap.entry.heading' | 'recap.entry.headingTogether' {
    return walksTheSlope(serviceId) ? 'recap.entry.heading' : 'recap.entry.headingTogether';
}
