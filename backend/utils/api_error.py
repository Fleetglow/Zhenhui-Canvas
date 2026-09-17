"""自定义 API 错误类"""

class ApiError(Exception):
    """统一的 API 异常，支持 HTTP 状态码和错误码"""
    
    def __init__(self, message: str, status_code: int = 500, error_code: str = None, details: any = None):
        """
        Args:
            message: 用户友好的错误信息
            status_code: HTTP 状态码
            error_code: 业务错误码（可选）
            details: 附加错误详情（可选）
        """
        super().__init__(message)
        self.message = message
        self.status_code = status_code
        self.error_code = error_code
        self.details = details

    def to_dict(self):
        """转换为响应字典。error 与 detail 同值，兼容新旧前端。"""
        result = {"error": self.message, "detail": self.message}
        if self.error_code:
            result["code"] = self.error_code
        if self.details is not None:
            result["details"] = self.details
        return result
