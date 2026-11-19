// One copy of the 404 error the read engines throw. http.server's readError answers any error with status 404 as a 404.
export class NotFound extends Error {
  status = 404;
}
