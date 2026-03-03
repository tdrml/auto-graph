import type { APIGatewayProxyResult } from 'aws-lambda';

function jsonResponse(statusCode: number, body: unknown): APIGatewayProxyResult {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export function success(body: unknown): APIGatewayProxyResult {
  return jsonResponse(200, body);
}

export function badRequest(message: string): APIGatewayProxyResult {
  return jsonResponse(400, { error: message });
}

export function serverError(message: string): APIGatewayProxyResult {
  return jsonResponse(500, { error: message });
}
