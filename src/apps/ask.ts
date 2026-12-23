import { textPage } from '../app';
import type { MakeApp } from '../app';

const make: MakeApp = () => ({ page: () => textPage('ASK\n\nNot built yet.\n\nDouble-tap: Home') });
export default make;
