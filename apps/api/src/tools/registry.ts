import { hasCapability, requiresConfirmation, TOOL_CATALOG, TOOL_INDEX } from "@weave-order/schema";
import type { MemberRole, ToolDescriptor } from "@weave-order/schema";
import { KernelError } from "../kernel";

export interface ToolRegistryOptions {
  /** 当前成员角色；工具目录按角色能力实时裁剪。 */
  role: MemberRole;
}

/**
 * 工具目录注册表（C-004 §2.2）。
 *
 * 工具清单只来自 `@weave-order/schema` 的 `TOOL_CATALOG`，本层不再手写第二份。
 * 读工具所有人可用；写工具要求对应能力；ACTION / TERMINAL 必须走确认卡。
 * 未登记的动作不会出现在这里，也就无法被会话执行。
 */
export class ToolRegistry {
  constructor(private readonly options: ToolRegistryOptions) {}

  list(): readonly ToolDescriptor[] {
    return TOOL_CATALOG.filter((descriptor) => this.canUse(descriptor));
  }

  /** 供模型检索：按关键字粗筛工具键、名称与描述。 */
  search(keyword: string): readonly ToolDescriptor[] {
    const needle = keyword.trim().toLowerCase();
    if (!needle) return this.list();
    return this.list().filter((descriptor) =>
      [descriptor.toolKey, descriptor.label, descriptor.description, descriptor.group]
        .join(" ")
        .toLowerCase()
        .includes(needle),
    );
  }

  get(toolKey: string): ToolDescriptor | undefined {
    const descriptor = TOOL_INDEX.get(toolKey);
    return descriptor && this.canUse(descriptor) ? descriptor : undefined;
  }

  /** 执行前取工具：未登记 / 无权 / 缺能力都会在这里被挡住。 */
  require(toolKey: string): ToolDescriptor {
    const descriptor = TOOL_INDEX.get(toolKey);
    if (!descriptor) {
      throw new KernelError("KERNEL_REJECTED", `动作 ${toolKey} 未登记，不能执行`, {
        reason: "TOOL_NOT_REGISTERED",
      });
    }
    if (!this.canUse(descriptor)) {
      throw new KernelError(
        "PERMISSION_DENIED",
        `当前角色没有 ${descriptor.requiredCapability ?? toolKey} 能力`,
      );
    }
    return descriptor;
  }

  /** 写工具调用前判断是否必须先生成确认卡。 */
  needsConfirmation(toolKey: string): boolean {
    return requiresConfirmation(this.require(toolKey));
  }

  private canUse(descriptor: ToolDescriptor): boolean {
    if (!descriptor.requiredCapability) return true;
    return hasCapability(this.options.role, descriptor.requiredCapability);
  }
}
