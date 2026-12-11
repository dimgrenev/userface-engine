/** Shared prop contract for parsing, normalization and state generation. */
export interface ComponentProp {
  name: string;
  type: string;
  required: boolean;
  description: string;
  defaultValue?: any;
  enumValues?: string[]; // Для enum типов
  fields?: ComponentProp[]; // Для object типов
  options?: string[]; // Для select-типов (string-literal unions)
}
