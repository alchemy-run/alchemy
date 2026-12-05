import * as Layer from "effect/Layer";
import { ActionGroup, ActionGroupProvider } from "./ActionGroup.ts";
import { AlertProcessingRule, AlertProcessingRuleProvider } from "./AlertProcessingRule.ts";
import { DiagnosticSetting, DiagnosticSettingProvider } from "./DiagnosticSetting.ts";
import { MetricsContainer, MetricsContainerProvider } from "./MetricsContainer.ts";
import { PipelineGroup, PipelineGroupProvider } from "./PipelineGroup.ts";
import { PrometheusRuleGroup, PrometheusRuleGroupProvider } from "./PrometheusRuleGroup.ts";
import { ScheduledQueryRule, ScheduledQueryRuleProvider } from "./ScheduledQueryRule.ts";
import {
  SmartDetectorAlertRule,
  SmartDetectorAlertRuleProvider,
} from "./SmartDetectorAlertRule.ts";
import { Workspace, WorkspaceProvider } from "./Workspace.ts";

export const resources = [
  ActionGroup,
  AlertProcessingRule,
  DiagnosticSetting,
  MetricsContainer,
  PipelineGroup,
  PrometheusRuleGroup,
  ScheduledQueryRule,
  SmartDetectorAlertRule,
  Workspace,
];
export const layers = () =>
  Layer.mergeAll(
    ActionGroupProvider(),
    AlertProcessingRuleProvider(),
    DiagnosticSettingProvider(),
    MetricsContainerProvider(),
    PipelineGroupProvider(),
    PrometheusRuleGroupProvider(),
    ScheduledQueryRuleProvider(),
    SmartDetectorAlertRuleProvider(),
    WorkspaceProvider(),
  );
