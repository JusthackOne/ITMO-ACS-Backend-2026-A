import { defaultMetadataStorage } from 'class-transformer/cjs/storage';
import { Express } from 'express';
import {
    getMetadataArgsStorage,
    RoutingControllersOptions,
} from 'routing-controllers';
import { routingControllersToSpec } from 'routing-controllers-openapi';
import * as swaggerUi from 'swagger-ui-express';
import { validationMetadatasToSchemas } from 'class-validator-jsonschema';
import SETTINGS from './config/settings';

type OpenApiSpec = ReturnType<typeof routingControllersToSpec>;

const serviceSpecs = [
    {
        path: '/docs/specs/properties.json',
        name: 'Rental properties',
        upstream: SETTINGS.PROPERTY_SERVICE_URL,
    },
    {
        path: '/docs/specs/bookings.json',
        name: 'Bookings and requests',
        upstream: SETTINGS.BOOKING_SERVICE_URL,
    },
    {
        path: '/docs/specs/engagement.json',
        name: 'Conversations, payments and reviews',
        upstream: SETTINGS.ENGAGEMENT_SERVICE_URL,
    },
];

function publicSpec(spec: OpenApiSpec, internalPath: string): OpenApiSpec {
    const paths = Object.fromEntries(
        Object.entries(spec.paths).filter(
            ([path]) => path !== internalPath && !path.startsWith(`${internalPath}/`),
        ),
    );

    return { ...spec, servers: [{ url: '/' }], paths };
}

export function useSwagger(
    app: Express,
    options: RoutingControllersOptions,
): Express {
    try {
        const schemas = validationMetadatasToSchemas({
            classTransformerMetadataStorage: defaultMetadataStorage,
            refPointerPrefix: '#/components/schemas/',
        });

        const storage = getMetadataArgsStorage();

        const spec = routingControllersToSpec(storage, options, {
            components: {
                schemas,
                securitySchemes: {
                    bearerAuth: {
                        type: 'http',
                        scheme: 'bearer',
                        bearerFormat: 'JWT',
                    },
                },
            },
            info: {
                title: 'JusthackOne-ACS-Backend API documentation',
                description: 'API documentation for house rental laboratory project',
                version: '1.0.0',
            },
        });

        const gateway = process.env.SWAGGER_PUBLIC_GATEWAY === 'true';
        const internalPath = `${(options.routePrefix ?? '').replace(/\/$/, '')}/internal`;
        const authSpecPath = '/docs-json';

        app.get(authSpecPath, (_req, res) => {
            res.json(gateway ? publicSpec(spec, internalPath) : spec);
        });

        if (gateway) {
            for (const { path, upstream } of serviceSpecs) {
                app.get(path, async (_req, res) => {
                    try {
                        const response = await fetch(new URL('/docs-json', upstream), {
                            redirect: 'error',
                            signal: AbortSignal.timeout(3000),
                        });
                        if (!response.ok) {
                            throw new Error(`OpenAPI endpoint returned ${response.status}`);
                        }

                        const serviceSpec: OpenApiSpec = await response.json();
                        res.json(publicSpec(serviceSpec, internalPath));
                    } catch (error) {
                        console.error(`Ошибка загрузки OpenAPI для ${path}:`, error);
                        res.status(502).json({ message: 'OpenAPI document unavailable' });
                    }
                });
            }
        }

        const urls = [
            { url: authSpecPath, name: 'Authentication and users' },
            ...serviceSpecs.map(({ path, name }) => ({ url: path, name })),
        ];

        app.use(
            '/docs',
            swaggerUi.serve,
            swaggerUi.setup(gateway ? undefined : spec, {
                customSiteTitle: 'Rental Service API',
                explorer: gateway,
                swaggerOptions: {
                    ...(gateway ? { urls, validatorUrl: null } : {}),
                    persistAuthorization: true,
                    requestInterceptor: (req: any) => {
                        try {
                            const url = new URL(req.url, window.location.origin);
                            if (
                                url.origin !== window.location.origin ||
                                url.pathname.startsWith('/docs')
                            ) {
                                return req;
                            }

                            const token =
                                window?.localStorage?.getItem(
                                    'swagger_access_token',
                                ) || null;

                            if (token && !req.headers?.Authorization) {
                                req.headers = req.headers || {};
                                req.headers.Authorization = `Bearer ${token}`;
                            }
                        } catch (e) {
                            // ignore
                        }

                        return req;
                    },
                    responseInterceptor: (res: any) => {
                        try {
                            const url: string = res?.url || '';
                            if (
                                url.includes('/api/auth/login') &&
                                res?.status === 200 &&
                                typeof res?.body === 'string'
                            ) {
                                const parsed = JSON.parse(res.body);
                                const token = parsed?.token;
                                if (typeof token === 'string' && token.length) {
                                    window?.localStorage?.setItem(
                                        'swagger_access_token',
                                        token,
                                    );
                                    // If Swagger UI is available, preauthorize automatically
                                    (window as any)?.ui?.preauthorizeApiKey?.(
                                        'bearerAuth',
                                        token,
                                    );
                                }
                            }
                        } catch (e) {
                            // ignore
                        }
                        return res;
                    },
                },
            }),
        );

        return app;
    } catch (error) {
        console.error('Ошибка настройки Swagger:', error);
        return app;
    }
}
