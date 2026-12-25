/** Lists every HTTP handler the application registers, from Nest metadata alone. */
import 'reflect-metadata';
import { RequestMethod, type Type } from '@nestjs/common';
import {
  HTTP_CODE_METADATA,
  METHOD_METADATA,
  MODULE_METADATA,
  PATH_METADATA,
  ROUTE_ARGS_METADATA,
} from '@nestjs/common/constants.js';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum.js';
import { AppModule } from '../app.module.js';

type ModuleRef = Type | { module: Type; imports?: ModuleRef[]; controllers?: Type[] };

function controllers(root: ModuleRef, seen = new Set<unknown>()): Type[] {
  const reference = 'forwardRef' in root ? (root.forwardRef as () => ModuleRef)() : root;
  if (seen.has(reference)) return [];
  seen.add(reference);
  const [type, extra] =
    'module' in reference ? [reference.module, reference] : [reference, undefined];
  const read = <T>(key: string): T[] => (Reflect.getMetadata(key, type) as T[] | undefined) ?? [];
  return [
    ...read<Type>(MODULE_METADATA.CONTROLLERS),
    ...(extra?.controllers ?? []),
    ...[...read<ModuleRef>(MODULE_METADATA.IMPORTS), ...(extra?.imports ?? [])].flatMap((child) =>
      controllers(child, seen),
    ),
  ];
}

export function controllerRoutes() {
  return controllers(AppModule).flatMap((controller) =>
    Object.getOwnPropertyNames(controller.prototype).flatMap((name) => {
      const handler = controller.prototype[name] as () => unknown;
      const requestMethod = Reflect.getMetadata(METHOD_METADATA, handler) as
        | RequestMethod
        | undefined;
      if (requestMethod === undefined) return [];
      const path =
        `/${Reflect.getMetadata(PATH_METADATA, controller)}/${Reflect.getMetadata(PATH_METADATA, handler)}`
          .replace(/\/+/g, '/')
          .replace(/(.)\/$/, '$1');
      // Keys are "<parameter type>:<index>"; `data` is the name in `@Query('name')`.
      const args = Object.entries(
        (Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, name) ?? {}) as Record<
          string,
          { data?: unknown }
        >,
      ).map(([key, value]) => ({ type: Number(key.split(':')[0]), data: value.data }));
      return [
        {
          controller,
          handler,
          method: RequestMethod[requestMethod],
          path,
          status:
            (Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ??
            (requestMethod === RequestMethod.POST ? 201 : 200),
          hasBody: args.some((arg) => arg.type === RouteParamtypes.BODY),
          queries: args.filter((arg) => arg.type === RouteParamtypes.QUERY).map((arg) => arg.data),
        },
      ];
    }),
  );
}
