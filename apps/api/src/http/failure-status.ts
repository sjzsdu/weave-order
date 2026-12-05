import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";

/**
 * 状态码 -> Nest 异常类。
 *
 * 用各自的异常类而不是裸 `HttpException`：响应体保持 `{message, error, statusCode}`
 * 的既有形状，客户端按 `error` 字段判分支的老逻辑不用跟着改。
 */
export function exceptionForStatus(status: number, message: string): HttpException {
  switch (status) {
    case 400:
      return new BadRequestException(message);
    case 403:
      return new ForbiddenException(message);
    case 404:
      return new NotFoundException(message);
    case 409:
      return new ConflictException(message);
    case 422:
      return new UnprocessableEntityException(message);
    default:
      return new HttpException({ message, statusCode: status }, status);
  }
}
