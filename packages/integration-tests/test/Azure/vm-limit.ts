import type { Limit } from "@alchemy.run/test";

/**
 * Suites that run virtual machines or scale sets share this limit. Each VM
 * family has a per-region vCPU quota (10 on a new pay-as-you-go
 * subscription), and a full run starts dozens of VM suites at once, so
 * creates past the quota fail with `QuotaExceeded`. Tests queue for a
 * permit without it counting against their timeouts.
 */
export const virtualMachines: Limit = {
  label: "azure-virtual-machines",
  permits: Number(process.env.ALCHEMY_TEST_AZURE_VM_PERMITS ?? 6),
};
