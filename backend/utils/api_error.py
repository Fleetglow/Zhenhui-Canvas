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


# 预定义常见错误
class GenerationFailedError(ApiError):
    """图片生成失败"""
    def __init__(self, message: str = "图片生成失败", details: any = None):
        super().__init__(message, status_code=502, error_code="GENERATION_FAILED", details=details)


class TaskNotFoundError(ApiError):
    """生成任务不存在"""
    def __init__(self, task_id: str = None):
        message = f"生成任务不存在: {task_id}" if task_id else "生成任务不存在"
        super().__init__(message, status_code=404, error_code="TASK_NOT_FOUND")


class ProjectNotFoundError(ApiError):
    """项目不存在"""
    def __init__(self, project_id: str = None):
        message = f"项目不存在: {project_id}" if project_id else "项目不存在"
        super().__init__(message, status_code=404, error_code="PROJECT_NOT_FOUND")


class InvalidParameterError(ApiError):
    """参数无效"""
    def __init__(self, message: str = "参数无效", details: any = None):
        super().__init__(message, status_code=400, error_code="INVALID_PARAMETER", details=details)


class UpstreamServiceError(ApiError):
    """上游服务错误"""
    def __init__(self, message: str = "上游服务错误", details: any = None):
        super().__init__(message, status_code=502, error_code="UPSTREAM_ERROR", details=details)


class ResourceNotFoundError(ApiError):
    """资源不存在"""
    def __init__(self, resource_type: str = "资源", resource_id: str = None):
        message = f"{resource_type}不存在"
        if resource_id:
            message += f": {resource_id}"
        super().__init__(message, status_code=404, error_code="RESOURCE_NOT_FOUND")
