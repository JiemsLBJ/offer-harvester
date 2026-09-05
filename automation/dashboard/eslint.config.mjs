import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // React 19 的性能咨询规则：对本仓库“加载后填充状态”的数据获取模式
      // 误报过多（同步 setState 只发生在挂载读取 localStorage / 派生输入框
      // 同步等场景）。正确性由类型检查与 E2E 覆盖。
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  globalIgnores(['.next/**', 'out/**', 'build/**', 'next-env.d.ts']),
]);

export default eslintConfig;
