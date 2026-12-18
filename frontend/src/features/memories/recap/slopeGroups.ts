/**
 * The groups whose name is a 坂 ("slope"). Only their copy may speak of a slope: the personal
 * poster's title (`personal/personalCopy.ts` `personalTitle`) and the member poster's foot.
 * Every other group (`yodel`, `default`) is drawn the same, in other words. Pure.
 */
import { serviceGroupId } from '../../../config/serviceGroup';

export const SLOPE_GROUPS = ['nogizaka', 'sakurazaka', 'hinatazaka'] as const;

/** Whether the service's group is one of {@link SLOPE_GROUPS}. */
export function walksTheSlope(serviceId: string): boolean {
    return (SLOPE_GROUPS as readonly string[]).includes(serviceGroupId(serviceId));
}
