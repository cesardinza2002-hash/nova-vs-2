import { textPage } from '../app';
import type { MakeApp } from '../app';

const make: MakeApp = () => ({ page: () => textPage('BRIEFING\n\nNot built yet.\n\nDouble-tap: Home') });
export default make;
