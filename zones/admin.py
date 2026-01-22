from django.contrib import admin

from zones.models import GpsZone, ZoneObject


@admin.register(GpsZone)
class GpsZoneAdmin(admin.ModelAdmin):
    list_display = ("id", "name", "latitude", "longitude", "radius_meters")
    search_fields = ("name",)


@admin.register(ZoneObject)
class ZoneObjectAdmin(admin.ModelAdmin):
    list_display = ("zone", "reference_image_url", "feature_type", "updated_at")
    list_filter = ("feature_type",)
    search_fields = ("zone__name",)
