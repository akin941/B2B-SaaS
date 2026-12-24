/**
 * Zod would try `new Function` to compile its parsers. Under a content security policy that forbids
 * it, the try itself is reported as a violation. It decides when a schema is built, so this has to
 * be imported before every module that builds one.
 */
import { z } from 'zod';

z.config({ jitless: true });
