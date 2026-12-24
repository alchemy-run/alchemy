import type { Limit } from "@alchemy.run/test";

/**
 * Suites that run virtual machines or scale sets share this limit. Each VM
 * family has a per-region vCPU quota (10 on a new pay-as-you-go
 * subscription; raise requests for the F and DASv4 families are not
 * auto-approved), and a full run starts dozens of VM suites at once, so
 * creates past the quota fail with `QuotaExceeded`. Some suites run two VMs
 * or 2-vCPU sizes, so four suites at a time stay under 10 vCPUs. Tests queue for a
 * permit without it counting against their timeouts.
 */
export const virtualMachines: Limit = {
  label: "azure-virtual-machines",
  permits: Number(process.env.ALCHEMY_TEST_AZURE_VM_PERMITS ?? 4),
};

/**
 * Suites that run container groups share this limit. Container Instances
 * allows 10 standard cores per region on a new pay-as-you-go subscription.
 * Past that, a group's restart (an in-place update) waits in `Creating`
 * for over ten minutes instead of failing, so the suites take turns.
 */
export const containerInstances: Limit = {
  label: "azure-container-instances",
  permits: Number(process.env.ALCHEMY_TEST_AZURE_ACI_PERMITS ?? 2),
};
