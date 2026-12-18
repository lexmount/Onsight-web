export type ApprovalRiskLevel = 'low' | 'medium' | 'high' | 'critical';

export interface ApprovalActionContext {
  layer: 'semantic' | 'cdp' | 'network';
  kind: 'click' | 'fill' | 'submit' | 'navigate' | 'upload' | 'http_mutation';
  url: string;
  domain: string;
  targetRole?: string;
  targetLabel?: string;
  detail?: string;
  risk: ApprovalRiskLevel;
}
