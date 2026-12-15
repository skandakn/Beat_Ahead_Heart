import { CallSession } from './session';
import type { ClinicalTelemetryContext } from './providers';

export interface ToolExecutionContext {
  callId: string;
  callerId: string;
  session?: CallSession;
  clinicalContext?: ClinicalTelemetryContext;
  timestamp: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, any>;
    required?: string[];
  };
  execute: (args: Record<string, any>, context: ToolExecutionContext) => Promise<any>;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface ToolCallResult {
  id: string;
  name: string;
  result: any;
  error?: string;
  executionTimeMs: number;
}
