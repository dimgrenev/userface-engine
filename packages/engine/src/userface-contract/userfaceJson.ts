import { normalizeUserfaceDocument, hasUserfaceComponentHeader, LEGACY_FONT_SCHEMA, LEGACY_COMPONENT_SCHEMA, USERFACE_SCHEMA } from './document.js';
import { isJsonRecord, parseJsonRecord } from './json.js';

export type UserfaceJsonState = {
  name?: string;
  props?: Record<string, unknown>;
};

export type UserfaceJsonPropSchema = {
  controlType?: unknown;
  default?: unknown;
  defaultValue?: unknown;
  description?: unknown;
  max?: unknown;
  min?: unknown;
  options?: unknown[];
  required?: unknown;
  step?: unknown;
  type?: string;
  validation?: Record<string, unknown>;
};

export type UserfaceJsonControl = {
  name: string;
  controlType?: unknown;
  defaultValue?: unknown;
  description?: unknown;
  max?: unknown;
  min?: unknown;
  options?: unknown[];
  required: boolean;
  step?: unknown;
  type: string;
};

/** Project-owned executable usage, resolved relative to this Userface file by the host. */
export type UserfaceJsonPreviewReference = {
  entryPath: string;
  exportName: string;
};

export class UserfaceJsonPreviewReferenceError extends Error {
  readonly code = 'UF_FACE_PREVIEW_REFERENCE_INVALID' as const;
  constructor(detail: string) {
    super(`Invalid Face preview reference: ${detail}`);
    this.name = 'UserfaceJsonPreviewReferenceError';
  }
}

/** Syntax only: the host must authorize the resolved file against its workspace. */
export function parseUserfaceJsonPreviewReference(value: unknown): UserfaceJsonPreviewReference {
  const record = readUserfaceJsonRecord(value);
  if (!record || Object.keys(record).some(key => key !== 'entryPath' && key !== 'exportName')) {
    throw new UserfaceJsonPreviewReferenceError('expected an object containing entryPath and exportName only.');
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'entryPath') || typeof record.entryPath !== 'string'
    || !Object.prototype.hasOwnProperty.call(record, 'exportName') || typeof record.exportName !== 'string') {
    throw new UserfaceJsonPreviewReferenceError('entryPath and exportName must be nonempty strings.');
  }
  const entryPath = record.entryPath.trim(), exportName = record.exportName.trim();
  if (!entryPath || !exportName || /[\u0000-\u001f\u007f]/.test(entryPath + exportName)) {
    throw new UserfaceJsonPreviewReferenceError('entryPath and exportName must be nonempty strings without control characters.');
  }
  if (entryPath.startsWith('/') || entryPath.includes('\\') || /^[a-z][a-z0-9+.-]*:/i.test(entryPath)
    || /[?#]/.test(entryPath)) {
    throw new UserfaceJsonPreviewReferenceError('entryPath must be a relative file path using forward slashes, without a URL, query or fragment.');
  }
  return { entryPath, exportName };
}

export type UserfaceJsonContract = {
  name?: string;
  preview?: UserfaceJsonPreviewReference;
  currentState?: Record<string, unknown>;
  initialProps?: Record<string, unknown>;
  rootProps?: Record<string, unknown>;
  rootChildren?: unknown;
  states?: UserfaceJsonState[];
  props?: Record<string, UserfaceJsonPropSchema>;
  controls?: UserfaceJsonControl[];
};

export function readUserfaceJsonRecord(value: unknown): Record<string, unknown> | undefined {
  return isJsonRecord(value) ? value : undefined;
}

export function hasUserfaceJsonRecordEntries(
  value: Record<string, unknown> | undefined | null,
): value is Record<string, unknown> {
  return !!value && Object.keys(value).length > 0;
}

const FACE_STATE_METADATA_KEYS = new Set([
  'canvas',
  'canvasColor',
  'device',
  'frame',
  'height',
  'mode',
  'scale',
  'scroll',
  'scrollX',
  'scrollY',
  'selected',
  'selectedId',
  'selectedIds',
  'selection',
  'theme',
  'viewport',
  'width',
  'zoom',
]);

function omitUserfaceJsonStateMetadata(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record || {})) {
    if (FACE_STATE_METADATA_KEYS.has(key)) continue;
    out[key] = value;
  }
  return out;
}

function normalizeUserfaceJsonStateProps(value: unknown, allowDirectProps: boolean): Record<string, unknown> | undefined {
  const state = readUserfaceJsonRecord(value);
  if (!state) return undefined;

  if (Object.prototype.hasOwnProperty.call(state, 'props')) {
    const nestedProps = readUserfaceJsonRecord(state.props);
    const siblingKeys = Object.keys(state).filter((key) => key !== 'props');
    const hasStateMetadata = siblingKeys.some((key) => FACE_STATE_METADATA_KEYS.has(key));
    if (
      nestedProps
      && hasUserfaceJsonRecordEntries(nestedProps)
      && (!allowDirectProps || siblingKeys.length === 0 || hasStateMetadata)
    ) {
      return nestedProps;
    }
    if (!allowDirectProps) return readUserfaceJsonRecord(state.props);
    if (nestedProps) {
      const flatState = { ...state };
      delete flatState.props;
      const metadataFreeFlatState = omitUserfaceJsonStateMetadata(flatState);
      const propsLikeState = hasUserfaceJsonRecordEntries(nestedProps)
        ? { ...metadataFreeFlatState, props: nestedProps }
        : metadataFreeFlatState;
      return hasUserfaceJsonRecordEntries(propsLikeState) ? propsLikeState : undefined;
    }
    return undefined;
  }

  if (!allowDirectProps) return undefined;
  const metadataFreeState = omitUserfaceJsonStateMetadata(state);
  return hasUserfaceJsonRecordEntries(metadataFreeState) ? metadataFreeState : undefined;
}

export function readUserfaceCurrentStateProps(value: unknown): Record<string, unknown> | undefined {
  return normalizeUserfaceJsonStateProps(value, true);
}

export function readUserfaceJsonState(value: unknown): UserfaceJsonState | undefined {
  const state = readUserfaceJsonRecord(value);
  if (!state) return undefined;
  return {
    name: typeof state.name === 'string' ? state.name : undefined,
    props: readUserfaceJsonRecord(state.props),
  };
}

function readUserfaceJsonObjectState(name: string, value: unknown): UserfaceJsonState | undefined {
  const props = normalizeUserfaceJsonStateProps(value, true);
  if (!hasUserfaceJsonRecordEntries(props)) return undefined;
  return { name, props };
}

export function readUserfaceJsonStates(value: unknown): UserfaceJsonState[] | undefined {
  if (Array.isArray(value)) {
    const states = value
      .map(readUserfaceJsonState)
      .filter((state): state is UserfaceJsonState => !!state);
    return states.length > 0 ? states : undefined;
  }

  const statesRecord = readUserfaceJsonRecord(value);
  if (!statesRecord) return undefined;
  const states = Object.entries(statesRecord)
    .map(([name, state]) => readUserfaceJsonObjectState(name, state))
    .filter((state): state is UserfaceJsonState => !!state);
  return states.length > 0 ? states : undefined;
}

export function readUserfaceJsonPropSchemaMap(value: unknown): Record<string, UserfaceJsonPropSchema> | undefined {
  const props = readUserfaceJsonRecord(value);
  if (!props) return undefined;

  const entries = Object.entries(props)
    .filter((entry): entry is [string, Record<string, unknown>] => isJsonRecord(entry[1]))
    .map(([key, schema]) => [
      key,
      {
        default: schema.default,
        defaultValue: schema.defaultValue,
        controlType: schema.controlType,
        description: schema.description,
        max: schema.max,
        min: schema.min,
        options: Array.isArray(schema.options) ? schema.options : undefined,
        required: schema.required,
        step: schema.step,
        type: typeof schema.type === 'string' ? schema.type : undefined,
        validation: readUserfaceJsonRecord(schema.validation),
      } satisfies UserfaceJsonPropSchema,
    ]);

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function readUserfaceJsonControlOptions(record: Record<string, unknown>): unknown[] | undefined {
  if (Array.isArray(record.options)) return record.options;
  const validation = readUserfaceJsonRecord(record.validation);
  return Array.isArray(validation?.enum) ? validation.enum : undefined;
}

export function readUserfaceJsonControls(value: unknown): UserfaceJsonControl[] | undefined {
  const controls = Array.isArray(value) ? value : [];
  const normalized: UserfaceJsonControl[] = [];
  for (const control of controls) {
    const record = readUserfaceJsonRecord(control);
    if (!record) continue;
    const name = typeof record.name === 'string' ? record.name.trim() : '';
    if (!name) continue;

    const next: UserfaceJsonControl = {
      name,
      type: typeof record.type === 'string' && record.type.trim() ? record.type.trim().toLowerCase() : 'string',
      required: Boolean(record.required),
      defaultValue: Object.prototype.hasOwnProperty.call(record, 'defaultValue')
        ? record.defaultValue
        : record.default,
      options: readUserfaceJsonControlOptions(record),
      description: record.description,
      controlType: record.controlType,
      min: record.min,
      max: record.max,
      step: record.step,
    };
    normalized.push(next);
  }
  return normalized.length > 0 ? normalized : undefined;
}

export function readUserfaceJsonPropsArrayControls(value: unknown): UserfaceJsonControl[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return readUserfaceJsonControls(value.map((prop) => {
    const record = readUserfaceJsonRecord(prop);
    return {
      name: record?.name,
      type: record?.type,
      default: record?.default,
      defaultValue: record?.defaultValue ?? record?.default,
      options: record?.options,
      required: record?.required,
      validation: record?.validation,
      description: record?.description,
      controlType: record?.controlType,
      min: record?.min,
      max: record?.max,
      step: record?.step,
    };
  }));
}

export function readUserfaceJsonTypedPropsControls(value: unknown): UserfaceJsonControl[] | undefined {
  const props = readUserfaceJsonRecord(value);
  if (!props) return undefined;
  const entries = Object.entries(props);
  if (!entries.some(([, definition]) => {
    const schema = readUserfaceJsonRecord(definition);
    return Boolean(schema?.type);
  })) {
    return undefined;
  }
  const controls = entries.map(([name, definition]) => {
    const schema = readUserfaceJsonRecord(definition);
    return {
      name,
      type: schema?.type ? String(schema.type) : undefined,
      defaultValue: schema?.default ?? schema?.defaultValue,
      options: Array.isArray(schema?.options) ? schema.options : undefined,
      required: schema?.required,
      validation: schema?.validation,
      description: schema?.description,
      controlType: schema?.controlType,
      min: schema?.min,
      max: schema?.max,
      step: schema?.step,
    };
  });
  return readUserfaceJsonControls(controls);
}

export function readUserfaceJsonSchemaPropsControls(value: unknown): UserfaceJsonControl[] | undefined {
  const schema = readUserfaceJsonRecord(value);
  const schemaProps = schema?.props;
  return readUserfaceJsonPropsArrayControls(schemaProps) || readUserfaceJsonTypedPropsControls(schemaProps);
}

export function readUserfaceJsonRootProps(value: unknown): Record<string, unknown> | undefined {
  const root = readUserfaceJsonRecord(value);
  return readUserfaceJsonRecord(root?.props);
}

function inferUserfaceJsonControlTypeFromValue(value: unknown): string {
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string') return 'string';
  if (Array.isArray(value)) return 'array';
  if (value && typeof value === 'object') return 'object';
  return 'string';
}

export function readUserfaceJsonCurrentStateControls(value: unknown): UserfaceJsonControl[] | undefined {
  const stateProps = readUserfaceCurrentStateProps(value);
  if (!hasUserfaceJsonRecordEntries(stateProps)) return undefined;
  return readUserfaceJsonControls(Object.entries(stateProps).map(([name, defaultValue]) => ({
    name,
    type: inferUserfaceJsonControlTypeFromValue(defaultValue),
    defaultValue,
  })));
}

function hasUserfaceJsonExpressionKey(record: Record<string, unknown>, key: string): boolean {
  return typeof record[key] === 'string' && String(record[key] || '').trim().length > 0;
}

function isUserfaceJsonExpressionRecord(value: unknown): value is Record<string, unknown> {
  const record = readUserfaceJsonRecord(value);
  return !!record && (
    hasUserfaceJsonExpressionKey(record, '$ref') ||
    hasUserfaceJsonExpressionKey(record, '$action')
  );
}

export function readUserfaceJsonRootPropsControls(value: unknown): UserfaceJsonControl[] | undefined {
  const rootProps = readUserfaceJsonRootProps(value);
  if (!hasUserfaceJsonRecordEntries(rootProps)) return undefined;
  return readUserfaceJsonControls(Object.entries(rootProps)
    .filter(([, defaultValue]) => !isUserfaceJsonExpressionRecord(defaultValue))
    .map(([name, defaultValue]) => ({
      name,
      type: inferUserfaceJsonControlTypeFromValue(defaultValue),
      defaultValue,
    })));
}

function mergeUserfaceJsonControls(...sources: Array<UserfaceJsonControl[] | undefined>): UserfaceJsonControl[] | undefined {
  const controls: UserfaceJsonControl[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    for (const control of source || []) {
      const name = String(control?.name || '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      controls.push(control);
    }
  }
  return controls.length > 0 ? controls : undefined;
}

function getUserfaceJsonArrayControlPreviewDefault(name: string): unknown[] {
  if (name === 'options') {
    return [
      { value: '1', label: 'Option 1' },
      { value: '2', label: 'Option 2' },
    ];
  }
  if (name === 'items') {
    return [
      { id: '1', value: '1', label: 'Item 1', title: 'Item 1', content: 'Content 1' },
      { id: '2', value: '2', label: 'Item 2', title: 'Item 2', content: 'Content 2' },
    ];
  }
  if (name === 'tabs') {
    return [
      { id: 'overview', value: 'overview', label: 'Overview', title: 'Overview', content: 'Overview content' },
      { id: 'details', value: 'details', label: 'Details', title: 'Details', content: 'Details content' },
    ];
  }
  if (name === 'columns') {
    return [
      { key: 'name', id: 'name', label: 'Name', title: 'Name', header: 'Name' },
      { key: 'status', id: 'status', label: 'Status', title: 'Status', header: 'Status' },
    ];
  }
  if (name === 'rows') {
    return [
      { id: '1', name: 'Alpha', status: 'Ready' },
      { id: '2', name: 'Beta', status: 'Draft' },
    ];
  }
  return [];
}

const FACE_JSON_PREVIEW_COLLECTION_CONTROLS = new Set([
  'columns',
  'items',
  'options',
  'rows',
  'tabs',
]);

export function pickUserfaceJsonControlDefault(control: UserfaceJsonControl, componentName?: string): unknown {
  if (control.defaultValue !== undefined) return control.defaultValue;

  const name = control.name.toLowerCase();
  const type = String(control.type || 'string').toLowerCase();
  if (name === 'label' || name === 'text' || name === 'title') return componentName || '';
  if (name === 'variant') return control.options?.[0] ?? 'primary';
  if (name === 'size') return control.options?.includes('medium') ? 'medium' : control.options?.[0] ?? 'medium';
  if (type === 'boolean') return false;
  if (type === 'number') return 0;
  if (type === 'array') return getUserfaceJsonArrayControlPreviewDefault(name);
  if (type === 'object') return {};
  return '';
}

export function applyUserfaceJsonSchemaDefaults(nextProps: Record<string, unknown>, face: UserfaceJsonContract): void {
  if (!face.props) return;
  for (const [key, definition] of Object.entries(face.props)) {
    if (nextProps[key] !== undefined) continue;
    const defaultValue = definition.default !== undefined ? definition.default : definition.defaultValue;
    if (defaultValue !== undefined) nextProps[key] = defaultValue;
  }
}

export function applyUserfaceJsonControlDefaults(nextProps: Record<string, unknown>, face: UserfaceJsonContract): void {
  for (const control of face.controls || []) {
    if (nextProps[control.name] !== undefined) continue;

    const name = control.name.toLowerCase();
    const type = String(control.type || 'string').toLowerCase();
    const hasExplicitDefault = control.defaultValue !== undefined;
    const needsPreviewSeed = control.required
      || (type === 'array' && FACE_JSON_PREVIEW_COLLECTION_CONTROLS.has(name));
    if (!hasExplicitDefault && !needsPreviewSeed) continue;

    nextProps[control.name] = pickUserfaceJsonControlDefault(control, face.name);
  }
}

export function readUserfaceJsonDefaultStateProps(face: UserfaceJsonContract): Record<string, unknown> | undefined {
  const states = face.states || [];
  const firstState =
    states.find((state) => String(state.name || '').trim().toLowerCase().includes('default') && hasUserfaceJsonRecordEntries(state.props)) ||
    states.find((state) => hasUserfaceJsonRecordEntries(state.props));
  return firstState?.props;
}

function readUserfaceJsonContextPath(context: Record<string, unknown>, path: string): unknown {
  const parts = String(path || '').split('.').map((part) => part.trim()).filter(Boolean);
  let cursor: unknown = context;
  for (const part of parts) {
    const record = readUserfaceJsonRecord(cursor);
    if (!record) return undefined;
    cursor = record[part];
  }
  return cursor;
}

function resolveUserfaceJsonValue(value: unknown, context: Record<string, unknown>): unknown {
  const record = readUserfaceJsonRecord(value);
  if (record && hasUserfaceJsonExpressionKey(record, '$ref')) {
    return readUserfaceJsonContextPath(context, String(record.$ref || ''));
  }
  if (record && hasUserfaceJsonExpressionKey(record, '$action')) {
    return { __ufMockFn: String(record.$action || 'action') };
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveUserfaceJsonValue(item, context));
  }
  if (record) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) {
      const resolved = resolveUserfaceJsonValue(item, context);
      if (resolved !== undefined) out[key] = resolved;
    }
    return out;
  }
  return value;
}

function isRenderableUserfaceJsonRootChild(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'number';
}

function resolveUserfaceJsonRootChildren(value: unknown, context: Record<string, unknown>): unknown {
  const resolved = resolveUserfaceJsonValue(value, context);
  if (isRenderableUserfaceJsonRootChild(resolved)) return resolved;
  if (!Array.isArray(resolved)) return undefined;
  const children = resolved.filter(isRenderableUserfaceJsonRootChild);
  return children.length > 0 ? children : undefined;
}

export function applyUserfaceJsonRootProps(nextProps: Record<string, unknown>, face: UserfaceJsonContract): void {
  const context = { props: { ...nextProps } };
  for (const [key, value] of Object.entries(face.rootProps || {})) {
    const resolved = resolveUserfaceJsonValue(value, context);
    if (resolved !== undefined) nextProps[key] = resolved;
  }

  if (face.rootChildren !== undefined) {
    const children = resolveUserfaceJsonRootChildren(face.rootChildren, { props: { ...nextProps } });
    if (children !== undefined) nextProps.children = children;
  }
}

export function resolveUserfaceJsonPreviewProps(
  baseProps: Record<string, unknown>,
  face: UserfaceJsonContract,
): Record<string, unknown> {
  const nextProps = { ...baseProps };
  if (hasUserfaceJsonRecordEntries(face.initialProps)) Object.assign(nextProps, face.initialProps);
  const defaultStateProps = readUserfaceJsonDefaultStateProps(face);
  if (hasUserfaceJsonRecordEntries(defaultStateProps)) Object.assign(nextProps, defaultStateProps);
  if (hasUserfaceJsonRecordEntries(face.currentState)) Object.assign(nextProps, face.currentState);

  applyUserfaceJsonSchemaDefaults(nextProps, face);
  applyUserfaceJsonControlDefaults(nextProps, face);
  applyUserfaceJsonRootProps(nextProps, face);
  return nextProps;
}

/**
 * Component discovery also accepts the older, unversioned props and v2 behavior
 * contracts. A filename by itself must never claim a font or unrelated config.
 */
export function readComponentContractCandidate(source: string): Record<string, unknown> | null {
  const value = parseJsonRecord(source);
  if (!value) return null;
  if (value.schema === USERFACE_SCHEMA || value.schema === LEGACY_COMPONENT_SCHEMA ||
    value.schema === LEGACY_FONT_SCHEMA || value.kind === 'font') {
    const doc = normalizeUserfaceDocument(value);
    return doc?.kind === 'component' ? doc : null;
  }
  if (isLikelyUserfaceJsonRecord(value)) return value;
  return typeof value.name === 'string' && ['behavior', 'keyboard', 'aria', 'composition', 'platform', 'usage']
    .some(key => isJsonRecord(value[key])) ? value : null;
}

export function isLikelyUserfaceJsonRecord(parsed: Record<string, unknown>): boolean {
  if (parsed.schema === LEGACY_FONT_SCHEMA || parsed.kind === 'font') return false;
  if ((parsed.schema === USERFACE_SCHEMA || parsed.schema === LEGACY_COMPONENT_SCHEMA)
    && !hasUserfaceComponentHeader(parsed)) return false;
  if (parsed.version === 'ui@1' && readUserfaceJsonRecord(parsed.root)?.type) return true;
  const schemaProps = readUserfaceJsonRecord(parsed.schema)?.props;
  const hasSchemaPropsContract = (Array.isArray(schemaProps) && schemaProps.length > 0)
    || !!readUserfaceJsonTypedPropsControls(schemaProps);
  const hasName = Boolean(parsed.name);
  if (hasName && Object.prototype.hasOwnProperty.call(parsed, 'preview')) return true;
  if (hasUserfaceComponentHeader(parsed) && parsed.root) return true;
  if (Array.isArray(parsed.controls)) return true;
  if (Array.isArray(parsed.props)) return true;
  if (hasSchemaPropsContract && hasName) return true;
  if (isJsonRecord(parsed.props) && hasName) return true;
  if ((Array.isArray(parsed.states) || isJsonRecord(parsed.states)) && hasName) return true;
  if (isJsonRecord(parsed.currentState)) return true;
  if (parsed.platform && parsed.currentState) return true;
  return false;
}

export function normalizeUserfaceJsonContract(parsed: Record<string, unknown>): UserfaceJsonContract | null {
  if (!isLikelyUserfaceJsonRecord(parsed)) return null;

  const preview = Object.prototype.hasOwnProperty.call(parsed, 'preview')
    ? parseUserfaceJsonPreviewReference(parsed.preview) : undefined;
  const currentState = readUserfaceCurrentStateProps(parsed.currentState);
  const initialProps = readUserfaceJsonRecord(parsed.initialProps);
  const root = readUserfaceJsonRecord(parsed.root);
  const rootProps = readUserfaceJsonRootProps(parsed.root);
  const hasRootChildren = !!root && Object.prototype.hasOwnProperty.call(root, 'children');
  const states = readUserfaceJsonStates(parsed.states);
  const props = readUserfaceJsonPropSchemaMap(parsed.props);
  const controls = mergeUserfaceJsonControls(
    readUserfaceJsonControls(parsed.controls),
    readUserfaceJsonPropsArrayControls(parsed.props),
    readUserfaceJsonTypedPropsControls(parsed.props),
    readUserfaceJsonSchemaPropsControls(parsed.schema),
    readUserfaceJsonRootPropsControls(parsed.root),
    readUserfaceJsonCurrentStateControls(parsed.currentState),
  );

  return {
    ...(typeof parsed.name === 'string' ? { name: parsed.name } : {}),
    ...(preview ? { preview } : {}),
    ...(currentState ? { currentState } : {}),
    ...(initialProps ? { initialProps } : {}),
    ...(rootProps ? { rootProps } : {}),
    ...(hasRootChildren ? { rootChildren: root?.children } : {}),
    ...(states && states.length > 0 ? { states } : {}),
    ...(props ? { props } : {}),
    ...(controls ? { controls } : {}),
  };
}

export function decodeUserfaceJsonContract(source: string): UserfaceJsonContract | null {
  const parsed = parseJsonRecord(source);
  return parsed ? normalizeUserfaceJsonContract(parsed) : null;
}
