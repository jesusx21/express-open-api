import autoBind from 'autobind-decorator';
import { InvalidAPISpecFormat, RouteNotDefinedInOpenAPISpec, ValidationError } from 'errors';
import { NextFunction } from 'express';
import { isEmpty, isNil } from 'lodash';

import SpecLoader from 'specLoader';
import {
  InvalidRequestHandler,
  OnError,
  Request,
  Response,
  OnMissingPath,
  ValidatorOptions,
  Validator,
  ErrorSchema,
  ErrorCodes,
  RequestData
} from 'types';


@autoBind
export default class RequestValidator {
  private specLoader: SpecLoader;
  private isAllowedNotDefinedPaths?: boolean;
  private errorHandler?: InvalidRequestHandler;
  private onError?: OnError;
  private onMissingPath?: OnMissingPath;

  constructor(specLoader: SpecLoader, options: ValidatorOptions) {
    this.specLoader = specLoader;
    this.isAllowedNotDefinedPaths = options.allowNotDefinedPaths;
    this.errorHandler = options.invalidRequestHandler;
    this.onError = options.onRequestValidationError;
    this.onMissingPath = options.onMissingPath;
  }

  async middleware(req: Request, res: Response, next: NextFunction) {
    const endpoint = this.resolveEndpoint(req);

    let validator: Validator;

    try {
      validator = await this.specLoader.findValidatorForEndpoint(req.method, endpoint);
    } catch (error) {
      if (error instanceof RouteNotDefinedInOpenAPISpec && !isNil(this.onMissingPath)) {
        try {
          this.onMissingPath(error, req.method, endpoint);
        } catch (errorOnHandler) {
          return this.handleError(errorOnHandler, req, res, next);
        }
      }

      if (error instanceof RouteNotDefinedInOpenAPISpec && this.isAllowedNotDefinedPaths) {
        return next();
      }

      return this.handleError(error, req, res, next);
    }

    if (this.hasQueryParameters(req) && !validator.parameters) {
      const error = new ValidationError('unexpected query parameters received');
      return this.handleError(error, req, res, next);
    }

    if (this.hasPayload(req) && !validator.body) {
      const error = new ValidationError('unexpected payload received');
      return this.handleError(error, req, res, next);
    }

    if (validator.parameters) {
      try {
        this.validateQueryParameters(validator, req);
      } catch (error) {
        return this.handleError(error, req, res, next);
      }
    }

    if (validator.body) {
      try {
        this.validateBody(validator, req);
      } catch (error) {
        return this.handleError(error, req, res, next);
      }
    }

    return next();
  }

  private resolveEndpoint(req: Request) {
    return req.baseUrl + req.route.path;
  }

  private validateQueryParameters(validator: Validator, req: Request) {
    validator.parameters?.validate({ path: req.params, query: req.query });

    if (validator.parameters?.errors) {
      throw new ValidationError(validator.parameters.errors);
    }
  }

  private validateBody(validator: Validator, req: Request) {
    validator.body?.validate(req.body);

    if (validator.body?.errors) {
      throw new ValidationError(validator.body.errors);
    }
  }

  private handleError(error: ErrorSchema, req: Request, res: Response, next: NextFunction) {
    if (isNil(this.errorHandler)) {
      this.defaultErrorHandler(error, req, res);
    } else {
      try {
        this.errorHandler(error, req, res, next);
      } catch (errorOnHandler) {
        this.defaultErrorHandler(errorOnHandler, req, res);
      }
    }

    if (this.onError) {
      const endpoint = this.resolveEndpoint(req);

      try {
        this.onError(error, req.method, endpoint, this.serializeRequestData(req));
      } catch {
        // ignore all errors on notification handlers
      }
    }
  }

  private defaultErrorHandler(error: any, _req: Request, res: Response) {
    if (error instanceof ValidationError) {
      res.status(400)
        .send({ code: ErrorCodes.BAD_REQUEST, errors: error.getErrors() });
    } else if (error instanceof InvalidAPISpecFormat) {
      res.status(500)
        .send({
          code: ErrorCodes.INVALID_API_SPEC_FORMAT,
          file: error.getFilePath(),
          error: error.getError()
        });
    } else if (error instanceof RouteNotDefinedInOpenAPISpec) {
      res.status(400)
        .send({
          code: ErrorCodes.ENDPOINT_NOT_DEFINED_IN_API_SPEC,
          method: error.getMethod(),
          endpoint: error.getEndpoint()
        });
    } else {
      res.status(500)
        .send({ code: ErrorCodes.INTERNAL_SERVER_ERROR, error });
    }
  }

  private serializeRequestData(req: Request) {
    const result: RequestData = {};

    if (this.hasPayload(req)) {
      result.body = req.body;
    }

    if (this.hasQueryParameters(req)) {
      result.query = req.query;
    }

    return result;
  }

  private hasQueryParameters(req: Request) {
    return !isEmpty(req.query);
  }

  private hasPayload(req: Request) {
    return !isEmpty(req.body);
  }
}
