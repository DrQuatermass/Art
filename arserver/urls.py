from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.urls import path
from django.views.generic import TemplateView

from zones.views import ZoneObjectView, TelemetryView

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/v1/zones/<int:gps_zone_id>/object", ZoneObjectView.as_view()),
    path("api/v1/telemetry", TelemetryView.as_view()),
    path("", TemplateView.as_view(template_name="index.html")),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
